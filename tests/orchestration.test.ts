import { join } from "node:path";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { Runtime, EXE } from "./runtime";
import { registerCase, run, shellJoin } from "./support";
import { ORDINARY_PROVIDER, write_executable } from "./provider_sim";

class OrchestrationBase extends Runtime {
  async configure() {
    mkdirSync(this.env.CLAUDE_CONFIG_DIR!, { recursive: true });
  }
  async cli(args: string[], caller?: number) {
    return run([EXE, ...args], { env: { ...this.env, CORGI_PANE: caller ? String(caller) : undefined }, check: false });
  }
  async task(id: number) {
    return (await this.rpc({ op: "task.get", target: `task:${id}` })).task;
  }
}
class ForkMessage extends OrchestrationBase {
  readonly sourceId = "11111111-1111-4111-8111-111111111111";
  async configure() {
    await super.configure();
    const history = join(this.env.CLAUDE_CONFIG_DIR!, "projects", "-example");
    mkdirSync(history, { recursive: true });
    writeFileSync(
      join(history, this.sourceId + ".jsonl"),
      JSON.stringify({ type: "user", cwd: this.temp.name, message: { content: "original context" } }) + "\n",
    );
    this.env.CORGI_CLAUDE_BIN = write_executable(
      join(this.temp.name, "claude"),
      ORDINARY_PROVIDER.replace(
        "const transcript=",
        `const idx=process.argv.indexOf('--session-id'); const sessionId=idx>=0 ? process.argv[idx+1] : '${this.sourceId}'; const transcript=`,
      )
        .replaceAll("'ordinary-'+provider", "sessionId")
        .replace(
          "const command=line.trim();",
          `const command=line.trim(); appendFileSync(join(process.env.HOME,sessionId+'.input'),command+'\\n'); if(command==='question') { event('UserPromptSubmit'); console.log('Working (esc to interrupt)'); await new Promise(resolve=>setTimeout(resolve,250)); console.log('side answer'); event('Stop'); continue; }`,
        ),
    );
  }
  async test_fork_saved_session_by_id_leaves_source_asleep_and_wait_returns_the_answer() {
    const file = join(this.env.CLAUDE_CONFIG_DIR!, "projects", "-example", this.sourceId + ".jsonl"),
      before = readFileSync(file, "utf8");
    const reply = await this.cli([
      "message",
      "--fork",
      `claude:${this.sourceId}`,
      "question",
      "--workspace",
      "1",
      "--wait",
      "--timeout",
      "10",
      "--json",
    ]);
    this.assertEqual(reply.code, 0, reply.stderr + reply.stdout);
    const [task] = JSON.parse(reply.stdout).tasks;
    this.assertIn("side answer", task.output);
    this.assertTrue(task.identity.session !== this.sourceId);
    const source = (await this.panes()).find((p: any) => p.agent.session === this.sourceId);
    this.assertTrue(source.dormant && source.id !== task.pane);
    this.assertEqual(readFileSync(file, "utf8"), before);
  }
  async test_fork_message_targets_child_and_ordinary_follow_up_reuses_it() {
    const sourceId = this.sourceId,
      executable = this.env.CORGI_CLAUDE_BIN!;
    const source = (
      await this.rpc({
        op: "session.command",
        command: { "pane.create": { workspace: 1, command: shellJoin([executable]) } },
      })
    ).result.pane;
    await this.until(async () =>
      (await this.panes()).some(
        (p: any) => p.id === source && p.agent.session === sourceId && p.agent.state === "idle",
      ),
    );
    const reply = await this.cli(["message", "--fork", `claude:${sourceId}`, "work", "--json"]);
    this.assertEqual(reply.code, 0, reply.stderr);
    const { task } = JSON.parse(reply.stdout);
    this.assertTrue(task.pane !== source && task.pane > 0);
    await this.until(
      async () =>
        (await this.task(task.id)).delivered &&
        (await this.panes()).some((p: any) => p.id === task.pane && p.agent.state === "working"),
      10,
    );
    const sessionId = (await this.task(task.id)).identity.session;
    this.assertTrue(sessionId !== sourceId);
    await this.rpc({
      op: "session.command",
      command: { "pane.send": { target: task.pane, text: "stop", enter: true } },
    });
    await this.until(async () => (await this.task(task.id)).state === "completed");
    const follow = await this.cli(["message", `pane:${task.pane}`, "follow-up", "--json"]);
    this.assertEqual(follow.code, 0, follow.stderr);
    await this.until(async () =>
      readFileSync(join(this.env.HOME!, sessionId + ".input"), "utf8").includes("follow-up"),
    );
    this.assertEqual(readFileSync(join(this.env.HOME!, sessionId + ".input"), "utf8").trim(), "work\nstop\nfollow-up");
    this.assertEqual(await Bun.file(join(this.env.HOME!, sourceId + ".input")).exists(), false);
  }
}
registerCase("ForkMessage", ForkMessage, { inherited: false });
class Orchestration extends OrchestrationBase {
  async test_task_listing_works_outside_a_pane_with_optional_workspace_filter() {
    const empty = await this.cli(["task", "list"]);
    this.assertEqual(empty.code, 0, empty.stderr);
    this.assertEqual(empty.stdout, "no tasks\n");
    const started = await this.cli(["run", "--workspace", "1", "--bg", "--json", "--", "/bin/sh", "-c", "sleep 10"]),
      task = JSON.parse(started.stdout).task;
    const listed = await this.cli(["task", "list"]);
    this.assertEqual(listed.code, 0, listed.stderr);
    this.assertIn(`task:${task.id}`, listed.stdout);
    this.assertIn("workspace:1", listed.stdout);
    const filtered = await this.cli(["task", "list", "--workspace", "1", "--json"]);
    this.assertEqual(filtered.code, 0, filtered.stderr);
    this.assertEqual(
      JSON.parse(filtered.stdout).snapshot.tasks.map((t: any) => t.id),
      [task.id],
    );
    const stale = await this.cli(["task", "list"], 999999);
    this.assertEqual(stale.code, 0, stale.stderr);
    const missing = await this.cli(["task", "list", "--workspace", "999999"]);
    this.assertNotEqual(missing.code, 0);
    this.assertIn("NoWorkspace", missing.stderr);
  }
  async test_session_names_work_outside_panes_and_closed_commands_remain_collectable() {
    const started = await this.cli([
        "run",
        "--workspace",
        "1",
        "--name",
        "checks",
        "--bg",
        "--json",
        "--",
        "/bin/sh",
        "-c",
        "sleep 1; printf named-output; exit 7",
      ]),
      task = JSON.parse(started.stdout).task;
    this.assertEqual(started.code, 0, started.stderr);
    const shown = await this.cli(["get", "checks", "--json"]);
    this.assertEqual(shown.code, 0, shown.stderr);
    this.assertEqual(JSON.parse(shown.stdout).session.task.id, `task:${task.id}`);
    const waited = await this.cli(["wait", "checks", "--timeout", "5", "--json"]);
    this.assertEqual(waited.code, 7, waited.stderr);
    this.assertIn("named-output", JSON.parse(waited.stdout).tasks[0].output);
    await this.until(async () => !(await this.panes()).some((p: any) => p.id === task.pane));
    const retained = await this.cli(["wait", `pane:${task.pane}`, "--timeout", "2", "--json"]);
    this.assertEqual(retained.code, 7, retained.stderr);
    this.assertEqual(JSON.parse(retained.stdout).tasks[0].id, task.id);
  }
  async test_foreground_collects_nonzero_exit_output_after_pane_closes() {
    const reply = await this.cli([
        "run",
        "--workspace",
        "1",
        "--name",
        "tests",
        "--json",
        "--",
        "/bin/sh",
        "-c",
        "printf 'collected-output\\n'; exit 7",
      ]),
      result = JSON.parse(reply.stdout);
    this.assertEqual(reply.code, 7, reply.stderr);
    this.assertEqual(result.reason, "exited");
    this.assertIn("collected-output", result.tasks[0].output);
    const task = result.tasks[0];
    await this.until(async () => !(await this.panes()).some((p: any) => p.id === task.pane));
    this.assertEqual((await this.task(task.id)).exit_code, 7);
  }
  async test_foreground_preserves_large_utf8_tail_in_json_and_text() {
    for (const json of [true, false]) {
      const reply = await this.cli([
        "run",
        "--workspace",
        "1",
        ...(json ? ["--json"] : []),
        "--",
        "/bin/sh",
        "-c",
        `LC_ALL=C awk 'BEGIN { for (i=0;i<170000;i++) printf "é"; printf "final 🎉" }'; exit 11`,
      ]);
      this.assertEqual(reply.code, 11, reply.stderr);
      const task = json ? JSON.parse(reply.stdout).tasks[0] : null;
      const output = task?.output ?? reply.stdout;
      this.assertTrue(output.endsWith("final 🎉"));
      this.assertTrue(!output.includes("�"));
      if (task) {
        this.assertTrue(task.truncated);
        this.assertTrue(Buffer.byteLength(output) <= 256 * 1024);
        this.assertEqual(task.output_end - task.output_start, Buffer.byteLength(output));
      } else this.assertIn("output_truncated", reply.stderr);
    }
  }
  async test_timeout_leaves_command_running_and_later_wait_collects_it() {
    const reply = await this.cli([
        "run",
        "--workspace",
        "1",
        "--timeout",
        "0",
        "--json",
        "--",
        "/bin/sh",
        "-c",
        "sleep 1; printf done",
      ]),
      result = JSON.parse(reply.stdout);
    this.assertEqual(reply.code, 124, reply.stderr);
    this.assertEqual(result.reason, "timeout");
    const waited = await this.cli(["wait", `task:${result.tasks[0].id}`, "--timeout", "5", "--json"]);
    this.assertEqual(waited.code, 0, waited.stderr);
    this.assertIn("done", JSON.parse(waited.stdout).tasks[0].output);
  }
  async test_interrupting_foreground_wait_leaves_accepted_work_collectable() {
    const proc = Bun.spawn(
      [EXE, "run", "--workspace", "1", "--timeout", "10", "--", "/bin/sh", "-c", "sleep 1; printf survived"],
      { env: this.env, stdout: "pipe", stderr: "pipe" },
    );
    this.addCleanup(async () => {
      if (proc.exitCode === null) proc.kill();
      await proc.exited;
    });
    const reader = proc.stderr.getReader();
    let text = "";
    while (!text.includes("task:")) {
      const { done, value } = await reader.read();
      if (done) this.fail("foreground run exited before accepting work");
      text += new TextDecoder().decode(value);
    }
    const id = /task:([0-9]+)/.exec(text)![1];
    await this.task(Number(id));
    proc.kill("SIGINT");
    const code = await proc.exited;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      text += new TextDecoder().decode(value);
    }
    reader.releaseLock();
    this.assertEqual(code, 130, text);
    const waited = await this.cli(["wait", `task:${id}`, "--timeout", "5", "--json"]);
    this.assertEqual(waited.code, 0, waited.stderr);
    this.assertIn("survived", JSON.parse(waited.stdout).tasks[0].output);
  }
  async test_output_wait_returns_while_program_keeps_running() {
    const started = await this.cli([
        "run",
        "--workspace",
        "1",
        "--bg",
        "--json",
        "--",
        "/bin/sh",
        "-c",
        "sleep 1; printf rea; sleep .2; printf dy; sleep 10",
      ]),
      task = JSON.parse(started.stdout).task;
    const waited = await this.cli(["wait", `task:${task.id}`, "--output", "ready", "--timeout", "5", "--json"]);
    this.assertEqual(waited.code, 0, waited.stderr);
    this.assertEqual(JSON.parse(waited.stdout).reason, "output");
    this.assertEqual((await this.task(task.id)).state, "running");
  }
  async test_live_reload_keeps_exit_status_and_reconnects_the_waiter() {
    const gate = join(this.temp.name, "finish");
    const proc = this.spawnCli([
      "run",
      "--workspace",
      "1",
      "--timeout",
      "10",
      "--",
      "/bin/sh",
      "-c",
      'printf before; while [ ! -f "$1" ]; do sleep .05; done; printf "after 🎉"; exit 9',
      "corgi-test",
      gate,
    ]);
    const stdout = new Response(proc.stdout).text();
    await this.until(async () => (await this.task(1).catch(() => null))?.output === "before");
    const pane = (await this.task(1)).pane;
    proc.kill("SIGSTOP");
    await this.rpc({ op: "server.reload", executable: EXE });
    writeFileSync(gate, "");
    await this.until(async () => !(await this.panes()).some((p: any) => p.id === pane));
    proc.kill("SIGCONT");
    this.assertEqual(await proc.exited, 9, await new Response(proc.stderr).text());
    this.assertEqual(await stdout, "beforeafter 🎉");
    this.assertEqual((await this.task(1)).exit_code, 9);
    this.assertEqual((await this.rpc({ op: "task.list" })).snapshot.tasks.length, 1);
  }
  spawnCli(args: string[], caller?: number) {
    const proc = Bun.spawn([EXE, ...args], {
      env: { ...this.env, CORGI_PANE: caller ? String(caller) : undefined },
      stdout: "pipe",
      stderr: "pipe",
    });
    this.addCleanup(async () => {
      if (proc.exitCode === null) proc.kill("SIGKILL");
      await proc.exited;
    });
    return proc;
  }
  async test_killed_foreground_run_remains_collectable_after_pane_cleanup() {
    const gate = join(this.temp.name, "finish");
    const proc = this.spawnCli([
      "run",
      "--workspace",
      "1",
      "--json",
      "--",
      "/bin/sh",
      "-c",
      'printf ready; while [ ! -f "$1" ]; do sleep .05; done; printf "last 🎉"; exit 12',
      "corgi-test",
      gate,
    ]);
    await this.until(async () => (await this.task(1).catch(() => null))?.output === "ready");
    proc.kill("SIGKILL");
    await proc.exited;
    writeFileSync(gate, "");
    const pane = (await this.task(1)).pane;
    await this.until(async () => !(await this.panes()).some((p: any) => p.id === pane));
    const waited = await this.cli(["wait", "task:1", "--json"]);
    this.assertEqual(waited.code, 12, waited.stderr);
    this.assertEqual(JSON.parse(waited.stdout).tasks[0].output, "readylast 🎉");
  }
  async test_handoff_does_not_restart_the_wait_deadline() {
    const started = await this.cli(["run", "--workspace", "1", "--bg", "--json", "--", "/bin/sh", "-c", "sleep 10"]),
      task = JSON.parse(started.stdout).task,
      start = performance.now(),
      waiter = this.cli(["wait", `task:${task.id}`, "--timeout", "3", "--json"]);
    await Bun.sleep(2400);
    await this.rpc({ op: "server.reload", executable: EXE });
    const reply = await waiter,
      result = JSON.parse(reply.stdout);
    this.assertEqual(reply.code, 124, reply.stderr);
    this.assertEqual(result.tasks[0].id, task.id);
    this.assertTrue(performance.now() - start < 4500, "wait deadline was extended across handoff");
    this.assertEqual((await this.task(task.id)).state, "running");
  }
  async test_helper_is_an_ordinary_tab_in_parent_workspace_and_queue_waits_for_completion() {
    const executable = write_executable(
      join(this.temp.name, "claude"),
      ORDINARY_PROVIDER.replaceAll("'ordinary-'+provider", "'ordinary-'+provider+'-'+process.pid"),
    );
    await this.rpc({
      op: "session.command",
      command: { "agent.command": { index: 0, command: shellJoin([executable]) } },
    });
    const parent = (
      await this.rpc({
        op: "session.command",
        command: { "pane.create": { workspace: 1, command: shellJoin([executable]) } },
      })
    ).result.pane;
    await this.until(async () =>
      (await this.panes()).some(
        (p: any) => p.id === parent && p.agent.provider === "claude" && p.agent.session && p.agent.state === "idle",
      ),
    );
    const empty = await this.cli(["wait", "--children", "any", "--timeout", "2", "--json"], parent);
    this.assertEqual(empty.code, 0, empty.stderr);
    this.assertEqual(JSON.parse(empty.stdout).tasks, []);
    const started = await this.cli(
      ["run", "--agent", "command/1", "--name", "reviewer", "--no-notify", "--bg", "--json", "work"],
      parent,
    );
    this.assertEqual(started.code, 0, started.stderr);
    const first = JSON.parse(started.stdout).task;
    await this.until(async () => (await this.task(first.id)).delivered);
    this.assertEqual(first.workspace, 1);
    this.assertTrue((await this.panes()).some((p: any) => p.id === first.pane));
    const detail = await this.cli(["get", "reviewer", "--json"], parent);
    this.assertEqual(detail.code, 0, detail.stderr);
    this.assertEqual(JSON.parse(detail.stdout).session.parent, `pane:${parent}`);
    this.assertEqual(JSON.parse(detail.stdout).session.task.id, `task:${first.id}`);
    const parentDetail = await this.cli(["get", `pane:${parent}`, "--json"]);
    this.assertTrue(
      JSON.parse(parentDetail.stdout).session.helpers.some((h: any) => h.target === `pane:${first.pane}`),
    );
    const busy = await this.cli(["message", "reviewer", "work", "--json"], parent);
    this.assertNotEqual(busy.code, 0);
    this.assertIn("AgentBusy", busy.stderr);
    const queued = this.spawnCli(["message", "reviewer", "work", "--busy", "queue", "--wait", "--json"], parent);
    await this.until(async () => (await this.task(first.id + 1).catch(() => null))?.state === "queued");
    const second = await this.task(first.id + 1);
    queued.kill("SIGINT");
    this.assertEqual(await queued.exited, 130, await new Response(queued.stderr).text());
    this.assertEqual((await this.task(second.id)).state, "queued");

    for (const signal of ["SIGINT", "SIGKILL", "SIGKILL"] as const) {
      const waiter = this.spawnCli(["wait", "--children", "any", "--json"], parent);
      await Bun.sleep(80);
      waiter.kill(signal);
      const code = await waiter.exited;
      if (signal === "SIGINT") this.assertEqual(code, 130);
      else this.assertEqual(waiter.signalCode, "SIGKILL");
    }
    const abandoned = this.spawnCli(["wait", "--children", "any", "--json"], parent);
    await Bun.sleep(80);
    abandoned.kill("SIGSTOP");
    await this.rpc({
      op: "session.command",
      command: { "pane.send": { target: first.pane, text: "stop", enter: true } },
    });
    await this.until(async () => (await this.task(second.id)).delivered);
    abandoned.kill("SIGKILL");
    await abandoned.exited;
    this.assertEqual((await this.task(first.id)).state, "completed");
    const news = await this.cli(["wait", "--children", "any", "--timeout", "2", "--json"], parent);
    this.assertEqual(news.code, 0, news.stderr);
    this.assertEqual(JSON.parse(news.stdout).tasks[0].id, first.id);
    await this.rpc({
      op: "session.command",
      command: { "pane.send": { target: first.pane, text: "stop", enter: true } },
    });
    const all = await this.cli(["wait", "--children", "all", "--timeout", "5", "--json"], parent);
    this.assertEqual(all.code, 0, all.stderr);
    this.assertTrue(JSON.parse(all.stdout).tasks.every((t: any) => t.state === "completed"));
    const next = await this.cli(["wait", "--children", "any", "--timeout", "2", "--json"], parent);
    this.assertEqual(next.code, 0, next.stderr);
    this.assertEqual(JSON.parse(next.stdout).tasks[0].id, second.id);
    const done = await this.cli(["wait", "--children", "any", "--timeout", "2", "--json"], parent);
    this.assertEqual(done.code, 0, done.stderr);
    this.assertEqual(JSON.parse(done.stdout).tasks, []);
    await this.rpc({ op: "session.command", command: { "pane.close": { target: parent } } });
    this.assertTrue((await this.panes()).some((p: any) => p.id === first.pane));
  }
}
registerCase("Orchestration", Orchestration, { inherited: false });
