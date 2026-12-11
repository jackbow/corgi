import { test, expect, spyOn } from "bun:test";
import { Runtime, Pane } from "./runtime";
import { Terminal } from "./pane/terminal";
import { Workspace } from "./workspace";
import { adapter, Text } from "./providers";
import { retitled } from "./observer_service";
import * as service from "./task_service";
import * as protocol from "./protocol";
import * as checkpoint from "./persist/checkpoint";
import * as accountLock from "./account_lock";
import { validateCheckpoint } from "./persist/schema";
import * as json from "./json";

const ctx = { socket: "/tmp/corgi-task-unit", executable: "/bin/corgi", theme: {} };
function fixture() {
  const r = new Runtime(),
    w = new Workspace(1, "/tmp");
  r.workspaces.items.push(w);
  r.workspaces.next_id = 2;
  const pane = (session: string) => {
    w.model.next_id = r.workspaces.next_pane_id;
    const id = w.model.newTab("");
    r.workspaces.next_pane_id = w.model.next_id;
    const p = new Pane(id, Terminal.create(80, 24), "/tmp");
    const actor = r.conversations.get("claude", session);
    actor.state.state = "idle";
    p.attachment.select(actor);
    r.panes.push(p);
    return p;
  };
  return { r, pane };
}
async function until(check: () => boolean, tick = () => {}) {
  const end = Date.now() + 5_000;
  while (!check()) {
    if (Date.now() > end) throw Error("TestTimedOut");
    tick();
    await Bun.sleep(5);
  }
}
const message = (target: number, text: string, busy = "reject", caller = 0) =>
  protocol.decode("task.message", { target: `pane:${target}`, workspace: 1, caller, text, busy });

test.each([0, 1])("standalone Codex tasks default to automatic review (caller %i)", async caller => {
  const { r, pane } = fixture();
  pane("parent");
  const create = spyOn(r, "create").mockRejectedValue(Error("CapturedLaunch"));
  try {
    await expect(
      service.start(r, ctx, protocol.decode("task.start", { workspace: 1, caller, agent: "codex", prompt: "work" })),
    ).rejects.toThrow("CapturedLaunch");
    expect(create.mock.calls[0][0].command?.includes("--approve-for-me")).toBe(!caller);
  } finally {
    create.mockRestore();
    r.destroy();
  }
});

test("helper launches respect provider account locks", async () => {
  const { r } = fixture(),
    release = accountLock.take("codex", "");
  try {
    await expect(
      service.start(r, ctx, protocol.decode("task.start", { workspace: 1, agent: "codex", prompt: "work" })),
    ).rejects.toThrow("AccountInUse");
    expect(r.tasks.tasks).toHaveLength(0);
  } finally {
    release();
    r.destroy();
  }
});
test("custom helper commands respect their detected provider account lock", async () => {
  const { r } = fixture(),
    release = accountLock.take("claude", "");
  r.agent_commands[0].set("claude");
  r.agent_commands[0].semantics.provider = "claude";
  try {
    await expect(
      service.start(r, ctx, protocol.decode("task.start", { workspace: 1, agent: "command/1", prompt: "work" })),
    ).rejects.toThrow("AccountInUse");
  } finally {
    release();
    r.destroy();
  }
});
test("repeated agent assignments do not accumulate terminal listeners", () => {
  const { r, pane } = fixture(),
    child = pane("child"),
    before = child.terminal.listenerCount("output");
  try {
    for (let i = 0; i < 20; i++) {
      const task = service.message(r, message(child.id, "work", "queue"));
      service.bind(r, ctx.socket);
      r.tasks.cancel(task);
    }
    expect(child.terminal.listenerCount("output")).toBe(before);
  } finally {
    r.destroy();
  }
});
test("an idle agent does not settle its launch assignment before a fresh completion", async () => {
  const { r, pane } = fixture(),
    child = pane("child"),
    channel = spyOn(adapter("claude").message!, "channel").mockResolvedValue(null);
  try {
    const task = r.tasks.add({ kind: "agent", workspace: 1, pane: child.id, prompt: "work", launched: true });
    expect(child.agent().state).toBe("idle");
    service.tick(r);
    await until(() => task.state === "running");
    service.tick(r);
    expect(task.state).toBe("running");
    expect(child.agent().state).toBe("idle");
  } finally {
    channel.mockRestore();
    r.destroy();
  }
});
test("first structured binding can adopt a provisional agent but a replacement cannot", () => {
  const { r, pane } = fixture(),
    child = pane("unused");
  try {
    child.attachment.detach();
    child.attachment.provisional.provider = "claude";
    child.attachment.provisional.state = "idle";
    const task = service.message(r, message(child.id, "work", "queue"));
    child.attachment.select(r.conversations.get("claude", "first"));
    child.agent().state = "working";
    service.tick(r);
    expect(task.identity?.session).toBe("first");
    expect(task.state).toBe("queued");
    child.attachment.select(r.conversations.get("claude", "replacement"));
    service.tick(r);
    expect(task).toMatchObject({ state: "interrupted", reason: "agent_changed" });
  } finally {
    r.destroy();
  }
});

test("a hidden Codex task survives its first session title and completes", async () => {
  const { r, pane } = fixture(),
    child = pane("unused"),
    session = "11111111-1111-4111-8111-111111111111";
  try {
    child.hidden = true;
    child.attachment.detach();
    child.attachment.provisional.provider = "codex";
    child.attachment.provisional.state = "idle";
    child.terminal.feed(
      "\x1b[1m›\x1b[0m \x1b[2mAsk Codex to do anything\x1b[0m\r\n\x1b[1m?\x1b[0m for shortcuts\x1b[1;3H",
    );
    const task = service.message(r, message(child.id, "work"));
    service.tick(r);
    await until(() => task.delivery === "typed");

    retitled(r, child, "codex", new Text(session));
    service.tick(r);
    expect(task.state).toBe("running");

    const actor = r.conversations.get("codex", session);
    child.attachment.select(actor);
    actor.state.beginTurn("first-turn");
    service.tick(r);
    expect(task.identity?.session).toBe(session);

    actor.state.endTurn("first-turn", "completed", "protocol", Date.now() * 1000);
    service.tick(r);
    expect(task).toMatchObject({ state: "completed", source: "protocol" });
  } finally {
    r.destroy();
  }
});

test("commands retain complete output and nonzero status after ordinary pane teardown", async () => {
  const { r } = fixture();
  try {
    const task = await service.start(
      r,
      ctx,
      protocol.decode("task.start", {
        workspace: 1,
        name: "tests",
        argv: ["/bin/sh", "-c", "printf 'ready\\n'; exit 7"],
      }),
    );
    await until(
      () => task.state === "failed",
      () => service.tick(r),
    );
    expect(task).toMatchObject({ exit_code: 7, reason: "exited" });
    expect(task.output).toContain("ready");
    r.close(task.pane);
    expect(service.get(r, protocol.decode("task.get", { target: `task:${task.id}` })).output).toContain("ready");
  } finally {
    r.destroy();
  }
});
test.each([false, true])("tracked prompts complete with hidden=%s without clearing UI receipts", async hidden => {
  const { r, pane } = fixture(),
    child = pane("child"),
    channel = spyOn(adapter("claude").message!, "channel").mockResolvedValue(null);
  try {
    child.hidden = hidden;
    const task = service.message(r, message(child.id, "review"));
    service.tick(r);
    await until(() => task.delivery !== null);
    service.tick(r);
    expect(task.state).toBe("running");
    const a = child.agent();
    a.beginTurn("new-turn");
    service.tick(r);
    a.endTurn("new-turn", "completed", "hook", Date.now() * 1000);
    service.tick(r);
    expect(task).toMatchObject({ state: "completed", source: "hook" });
    expect(a.observation.unread()).toBe(true);
  } finally {
    channel.mockRestore();
    r.destroy();
  }
});
test("queued prompts are FIFO and cannot be advanced by startup idle or an old-turn receipt", async () => {
  const { r, pane } = fixture(),
    child = pane("child"),
    sent: string[] = [],
    channel = spyOn(adapter("claude").message!, "channel").mockImplementation(async () => async text => {
      sent.push(text);
    });
  try {
    child.agent().turn = new Text("old");
    const first = service.message(r, message(child.id, "first", "queue")),
      second = service.message(r, message(child.id, "second", "queue"));
    service.tick(r);
    await until(() => first.delivery !== null);
    expect(sent).toEqual(["first"]);
    child.agent().recordCompletion("old", "completed", "hook", false);
    service.tick(r);
    expect(first.state).toBe("running");
    expect(second.state).toBe("queued");
    child.agent().beginTurn("first");
    service.tick(r);
    child.agent().endTurn("first", "completed", "hook", Date.now() * 1000);
    service.tick(r);
    service.tick(r);
    await until(() => second.delivery !== null);
    expect(sent).toEqual(["first", "second"]);
  } finally {
    channel.mockRestore();
    r.destroy();
  }
});
test("busy rejection and unsupported steering never submit a prompt", () => {
  const { r, pane } = fixture(),
    child = pane("child");
  try {
    child.agent().beginTurn("turn");
    expect(() => service.message(r, message(child.id, "x"))).toThrow("AgentBusy");
    expect(() => service.message(r, message(child.id, "x", "steer"))).toThrow("SteeringUnsupported");
    expect(r.tasks.tasks).toHaveLength(0);
  } finally {
    r.destroy();
  }
});
test("steering joins exactly the active turn, and queued work waits for it", async () => {
  const { r, pane } = fixture(),
    child = pane("child"),
    a = child.agent();
  a.provider = "codex";
  a.session = new Text("thread");
  a.beginTurn("turn");
  const steer = spyOn(adapter("codex").message!, "steer").mockResolvedValue(undefined);
  try {
    const task = service.message(r, message(child.id, "steer me", "steer"));
    service.tick(r);
    await until(() => task.delivery !== null);
    expect(steer).toHaveBeenCalledWith("thread", "turn", "steer me", "");
    expect(task.joined).toBe(true);
    a.endTurn("turn", "completed", "hook", Date.now() * 1000);
    service.tick(r);
    expect(task.state).toBe("completed");
  } finally {
    steer.mockRestore();
    r.destroy();
  }
});
test("uncertain delivery is never retried and blocks later queued prompts", async () => {
  const { r, pane } = fixture(),
    child = pane("child"),
    channel = spyOn(adapter("claude").message!, "channel").mockImplementation(async () => async () => {
      throw Error("DeliveryUnknown");
    });
  try {
    const first = service.message(r, message(child.id, "first", "queue")),
      second = service.message(r, message(child.id, "second", "queue"));
    service.tick(r);
    await until(() => first.state === "unknown");
    service.tick(r);
    service.tick(r);
    expect(channel).toHaveBeenCalledTimes(1);
    expect(second).toMatchObject({ state: "blocked", reason: "delivery_uncertain", delivered: false });
  } finally {
    channel.mockRestore();
    r.destroy();
  }
});
test.each([false, true])(
  "parent notes with hidden=%s defer while busy and never target a replacement",
  async hidden => {
    const { r, pane } = fixture(),
      parent = pane("parent"),
      child = pane("child"),
      sent: string[] = [],
      channel = spyOn(adapter("claude").message!, "channel").mockImplementation(async () => async text => {
        sent.push(text);
      });
    try {
      child.hidden = hidden;
      const task = r.tasks.add({ kind: "agent", workspace: 1, pane: child.id, parent: service.identity(parent) });
      parent.agent().beginTurn("busy");
      r.tasks.set(task, "completed");
      service.tick(r);
      expect(sent).toEqual([]);
      parent.agent().state = "idle";
      service.tick(r);
      await until(() => r.tasks.notes[0].delivery === "sent");
      service.tick(r);
      expect(sent).toHaveLength(1);
      expect(r.tasks.tasks).toHaveLength(1);
      const another = r.tasks.add({ kind: "agent", workspace: 1, pane: child.id, parent: service.identity(parent) });
      parent.attachment.select(r.conversations.get("claude", "replacement"));
      r.tasks.set(another, "failed");
      service.tick(r);
      expect(r.tasks.notes[1].delivery).toBe("suppressed");
      expect(sent).toHaveLength(1);
      expect(r.pane(child.id)).not.toBeNull();
    } finally {
      channel.mockRestore();
      r.destroy();
    }
  },
);
test("automated notes and queued work wait for a recognized draft to clear", async () => {
  const { r, pane } = fixture(),
    parent = pane("p"),
    child = pane("c"),
    sent: string[] = [],
    channel = spyOn(adapter("claude").message!, "channel").mockImplementation(async () => async text => {
      sent.push(text);
    });
  try {
    parent.terminal.feed("─".repeat(30) + "\r\n❯ unfinished draft\r\n" + "─".repeat(30));
    const done = r.tasks.add({ kind: "agent", workspace: 1, pane: child.id, parent: service.identity(parent) });
    r.tasks.set(done, "completed");
    service.tick(r);
    await Bun.sleep(0);
    expect(sent).toEqual([]);
    parent.terminal.feed("\x1b[2J\x1b[H" + "─".repeat(30) + "\r\n❯ \r\n" + "─".repeat(30));
    service.tick(r);
    await until(() => r.tasks.notes[0].delivery === "sent");
    expect(sent).toHaveLength(1);
  } finally {
    channel.mockRestore();
    r.destroy();
  }
});
test("paused background work cannot settle a tracked agent task", async () => {
  const { r, pane } = fixture(),
    child = pane("child"),
    channel = spyOn(adapter("claude").message!, "channel").mockResolvedValue(null);
  try {
    const task = service.message(r, message(child.id, "work"));
    service.tick(r);
    await until(() => task.delivery !== null);
    child.agent().beginTurn("turn");
    service.tick(r);
    child.agent().endTurn("turn", "completed", "hook", Date.now() * 1000);
    child.agent().paused = true;
    service.tick(r);
    expect(task.state).toBe("running");
    child.agent().paused = false;
    service.tick(r);
    expect(task.state).toBe("completed");
  } finally {
    channel.mockRestore();
    r.destroy();
  }
});
test("a replaced child cannot complete or receive a tracked task after channel discovery", async () => {
  const { r, pane } = fixture(),
    child = pane("child"),
    release = Promise.withResolvers<null>(),
    channel = spyOn(adapter("claude").message!, "channel").mockImplementation(() => release.promise);
  try {
    const task = service.message(r, message(child.id, "work"));
    service.tick(r);
    child.attachment.select(r.conversations.get("claude", "replacement"));
    release.resolve(null);
    await until(() => task.state === "failed");
    expect(task.reason).toBe("AgentChanged");
    expect(child.terminal.native({ op: "takePending" })).toBe("");
  } finally {
    channel.mockRestore();
    r.destroy();
  }
});
test("a queued prompt stays unsent when its target becomes busy during channel discovery", async () => {
  const { r, pane } = fixture(),
    child = pane("child"),
    release = Promise.withResolvers<null>(),
    channel = spyOn(adapter("claude").message!, "channel").mockImplementation(() => release.promise);
  try {
    const task = service.message(r, message(child.id, "work", "queue"));
    service.tick(r);
    child.agent().beginTurn("manual");
    release.resolve(null);
    await until(() => task.state === "queued");
    expect(task).toMatchObject({ delivered: false, prompt: "work" });
    expect(child.terminal.native({ op: "takePending" })).toBe("");
    child.agent().state = "idle";
    service.tick(r);
    await until(() => task.delivery !== null);
    expect(channel).toHaveBeenCalledTimes(2);
  } finally {
    channel.mockRestore();
    r.destroy();
  }
});
test("checkpoints preserve orchestration without changing native subagent links", async () => {
  const { r, pane } = fixture(),
    parent = pane("parent"),
    child = pane("child"),
    restored = new Runtime();
  try {
    const task = service.message(r, message(child.id, "work", "queue", parent.id));
    const state = checkpoint.capture(r, true);
    await checkpoint.restore(restored, state, true, ctx.socket, ctx.executable, false);
    expect(restored.tasks.get(task.id)).toMatchObject({
      state: "queued",
      prompt: "work",
      parent: service.identity(parent),
    });
    expect(restored.conversations.items.every(a => a.parent === null)).toBe(true);
  } finally {
    r.destroy();
    restored.destroy();
  }
});
test("saved task records reject duplicate IDs, broken output cursors, and unbounded decoder state", () => {
  const { r } = fixture();
  try {
    r.tasks.add({ kind: "command", workspace: 1 });
    const state = checkpoint.capture(r, true);
    expect(() => validateCheckpoint(state)).not.toThrow();
    const duplicate = json.clone(state);
    duplicate.tasks.tasks.push(duplicate.tasks.tasks[0]);
    expect(() => validateCheckpoint(duplicate)).toThrow();
    const cursor = json.clone(state);
    cursor.tasks.tasks[0].output = "inconsistent";
    expect(() => validateCheckpoint(cursor)).toThrow();
    const decoder = json.clone(state);
    decoder.tasks.tasks[0].decoder.pending = [0, 1, 2, 3];
    expect(() => validateCheckpoint(decoder)).toThrow("Overflow");
  } finally {
    r.destroy();
  }
});

test("helper launches inherit their parent's subgroup and can select or create another", async () => {
  const { r, pane } = fixture(),
    parent = pane("parent"),
    ws = r.workspaces.items[0],
    group = ws.agent_groups.create("Feature");
  ws.agent_groups.add(group.id, { pane: parent.id });
  const create = spyOn(r, "create").mockImplementation(async () => pane(`child-${r.panes.length}`).id);
  try {
    const start = (fields: object = {}) =>
      service.start(
        r,
        ctx,
        protocol.decode("task.start", {
          caller: parent.id,
          workspace: ws.id,
          agent: "claude",
          prompt: "Review",
          ...fields,
        }),
      );
    await start();
    const inherited = r.panes.at(-1)!;
    expect(ws.agent_groups.containing({ pane: inherited.id })?.id).toBe(group.id);
    await start({ group: "Research" });
    const research = ws.agent_groups.containing({ pane: r.panes.at(-1)!.id })!;
    expect(research.name).toBe("Research");
    expect(research.id).not.toBe(group.id);
    await start({ group: String(research.id) });
    expect(ws.agent_groups.containing({ pane: r.panes.at(-1)!.id })).toBe(research);
    expect(ws.agent_groups.items).toHaveLength(2);
    const before = r.panes.length;
    await expect(start({ group: "999" })).rejects.toThrow("NoAgentGroup");
    await expect(start({ group: "  " })).rejects.toThrow("InvalidName");
    expect(r.panes).toHaveLength(before);
  } finally {
    create.mockRestore();
    r.destroy();
  }
});

test("hidden commands retain output, exit status and CLI targeting without entering groups", async () => {
  const { r } = fixture();
  try {
    const task = await service.start(
      r,
      ctx,
      protocol.decode("task.start", {
        workspace: 1,
        name: "hidden-check",
        hidden: true,
        group: "helpers",
        argv: ["/bin/echo", "hidden-output"],
      }),
    );
    expect(r.pane(task.pane)?.hidden).toBe(true);
    expect(r.getWorkspace(1).agent_groups.slice()).toEqual([]);
    await until(
      () => task.state === "completed",
      () => service.tick(r),
    );
    expect(service.get(r, protocol.decode("task.get", { workspace: 1, target: "hidden-check" }))).toMatchObject({
      exit_code: 0,
      output: "hidden-output\r\n",
    });
    for (const live of [false, true]) {
      const saved = checkpoint.capture(r, live),
        restored = new Runtime();
      try {
        validateCheckpoint(json.clone(saved));
        await checkpoint.restore(restored, saved, live, ctx.socket, ctx.executable, false);
        expect(restored.pane(task.pane)?.hidden).toBe(true);
      } finally {
        restored.destroy();
      }
    }
  } finally {
    r.destroy();
  }
});

test("fork messages wait for a distinct child session, follow-ups reuse it, and a fork can branch again", async () => {
  const { r, pane } = fixture(),
    source = pane("source"),
    child = pane("source"),
    grandchild = pane("grandchild");
  const fork = spyOn(r, "forkAgent").mockResolvedValueOnce(child.id).mockResolvedValueOnce(grandchild.id);
  const channel = spyOn(adapter("claude").message!, "channel").mockResolvedValue(null);
  try {
    const task = await service.forkMessage(r, ctx, message(source.id, "question", "reject", source.id), () => {});
    service.tick(r);
    expect(task.delivered).toBe(false);
    expect(() => service.message(r, message(child.id, "too early", "queue"))).toThrow("AgentBusy");
    await expect(service.forkMessage(r, ctx, message(child.id, "too early"), () => {})).rejects.toThrow("AgentBusy");
    const actor = r.conversations.get("claude", "child");
    actor.state.state = "idle";
    child.attachment.select(actor);
    service.tick(r);
    await until(() => task.delivery !== null);
    expect(task.identity?.session).toBe("child");
    actor.state.beginTurn("answer");
    service.tick(r);
    actor.state.endTurn("answer", "completed", "protocol", Date.now() * 1000);
    service.tick(r);
    expect(task.state).toBe("completed");
    expect(r.tasks.notes.every(n => n.delivery === "suppressed")).toBe(true);
    const follow = service.message(r, message(child.id, "follow up", "queue"));
    expect(follow.identity?.session).toBe("child");
    expect(fork).toHaveBeenCalledTimes(1);
    const nested = await service.forkMessage(r, ctx, message(child.id, "branch again"), () => {});
    expect(nested.pane).toBe(grandchild.id);
    expect(nested.fork_source?.session).toBe("child");
  } finally {
    channel.mockRestore();
    r.destroy();
  }
});
