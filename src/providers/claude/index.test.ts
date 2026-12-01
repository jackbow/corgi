import { test, expect } from "bun:test";
import * as claude from "./index";
test("transcript lines decode their envelope and drop subagent lines", () => {
  const line = claude.Line.decode({
    type: "assistant",
    sessionId: "s",
    timestamp: "t",
    message: { model: "m" },
  })!;
  expect(line.type).toBe("assistant");
  expect(line.sessionId).toBe("s");
  expect(line.timestamp).toBe("t");
  expect(line.message.model).toBe("m");
  expect(claude.Line.decode({ type: "file-history-snapshot", isSidechain: false })?.type).toBeNull();
  expect(
    claude.Line.decode({
      type: "assistant",
      sessionId: "s",
      isSidechain: true,
    }),
  ).toBeNull();
});
test("a subagent's lines belong to the subagent, in the file beside its session's", () => {
  const own = { type: "assistant", sessionId: "s" },
    child = {
      type: "assistant",
      sessionId: "s",
      isSidechain: true,
      agentId: "a1",
    };
  expect(claude.Line.of(own, "s")).not.toBeNull();
  expect(claude.Line.of(own, "a1")).toBeNull();
  expect(claude.Line.of(child, "a1")).not.toBeNull();
  expect(claude.Line.of(child, "s")).toBeNull();
  expect(claude.subagentTranscript("/p/s.jsonl", "s", "a1")).toBe("/p/s/subagents/agent-a1.jsonl");
});
test("task notices name their task, and how it ended once it has", () => {
  for (const [text, id, status] of [
    [
      '<task-notification>\n<task-id>bepm4nu57</task-id>\n<tool-use-id>toolu_1</tool-use-id>\n<status>completed</status>\n<summary>Monitor "probe" stream ended</summary>\n<event>done</event>\n</task-notification>',
      "bepm4nu57",
      "completed",
    ],
    [
      '<task-notification>\n<task-id>b8eldxmdy</task-id>\n<status>killed</status>\n<summary>Task "probe" was stopped by the user</summary>\n</task-notification>',
      "b8eldxmdy",
      "killed",
    ],
    [
      '<task-notification>\n<task-id>bu7xsz0ou</task-id>\n<summary>Monitor event: "ci"</summary>\n<event><status>killed</status></event>\n</task-notification>',
      "bu7xsz0ou",
      null,
    ],
  ] as const) {
    const notice = claude.TaskNotice.decode(text)!;
    expect(notice.id).toBe(id);
    expect(notice.status).toBe(status);
  }
  expect(claude.TaskNotice.decode("check CI again")).toBeNull();
  expect(claude.TaskNotice.decode("<task-notification><summary>no id</summary></task-notification>")).toBeNull();
});
test("plans read as Claude's tier refines its kind", () => {
  for (const [kind, tier, label] of [
    ["max", "default_claude_max_5x", "Max 5x"],
    ["claude_max", "default_claude_max_20x", "Max 20x"],
    ["pro", "default_claude_ai", "Pro"],
    ["claude_team", "default_raven", "Team"],
    ["", "default_claude_ai", ""],
  ])
    expect(claude.plan(kind, tier).text()).toBe(label);
});

test("fresh Claude launches pass a session ID so Corgi opens a conversation directly instead of agent view", async () => {
  const fixed = () => "11111111-2222-4333-8444-555555555555";
  for (const args of [
    [],
    ["--dangerously-skip-permissions"],
    ["--model", "opus", "--effort", "high"],
    ["--model=sonnet", "--verbose", "--brief"],
    ["--debug"],
    ["--debug", "hooks"],
    ["--add-dir", "/tmp/a", "/tmp/b", "--settings", "s.json"],
  ]) {
    expect(claude.prepareArgs(args, fixed)).toEqual([...args, "--session-id", fixed()]);
  }
  const prepared = await claude.adapter.launch.prepare!([], "claude");
  expect(prepared.args[0]).toBe("--session-id");
  expect(prepared.args[1]).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);

  for (const args of [
    ["--resume", "s1"],
    ["--resume=s1"],
    ["-r", "s1"],
    ["--continue"],
    ["-c"],
    ["--session-id", "s1"],
    ["--resume", "s1", "--fork-session", "--session-id", "s2"],
    ["attach", "19e909c5"],
    ["agents"],
    ["--debug", "agents"],
    ["--settings", "s.json", "agents"],
    ["auth", "status"],
    ["--print", "hello"],
    ["-p", "hello"],
    ["--bg"],
    ["--cloud"],
    ["--desktop"],
    ["--help"],
    ["--version"],
    ["explain this repo"],
  ]) {
    expect(claude.prepareArgs(args, fixed)).toEqual(args);
  }
});
