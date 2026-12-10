import { expect, test } from "bun:test";
import { due, lifetime, localText, sideArgs } from "./chat_handoff";
for (const provider of ["claude", "codex"] as const) {
  test(provider + " captures once the last minute starts, including an early context trigger", () => {
    const at = 1000,
      expires = at + lifetime(provider);
    expect(due(expires - 60001, at, expires, false)).toBe(false);
    expect(due(expires - 60000, at, expires, false)).toBe(true);
    expect(due(at + 1000, at, expires, true)).toBe(true);
    expect(due(expires, at, expires, true)).toBe(false);
    const prompt = sideArgs({ provider, session: "parent-id", account: "", cwd: "/tmp" }).at(-1)!;
    expect(prompt).toContain("decisions and their rationale");
    expect(prompt).toContain("how it was verified");
    expect(sideArgs({ provider, session: "parent-id", account: "", cwd: "/tmp" })).toContain(
      provider === "claude" ? "--fork-session" : "fork",
    );
  });
}
test("a missed window reads local recap and reply without rendering terminal escapes", () => {
  const text = localText([
    { subtype: "away_summary", content: "Fixed the parser" },
    { payload: { type: "task_complete", last_agent_message: "Next: test\x1b[2J" } },
  ]);
  expect(text).toContain("Fixed the parser");
  expect(text).toContain("Next: test");
  expect(text).not.toContain("\x1b");
});

test("the observer forks once per idle period and keeps its handoff across a restart", async () => {
  const { Worker, saved } = await import("./chat_handoff");
  const { mkdtempSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const dir = mkdtempSync(tmpdir() + "/corgi-chat-handoff-");
  const old = process.env.XDG_STATE_HOME;
  process.env.XDG_STATE_HOME = dir;
  try {
    const now = Date.now(),
      at = now - lifetime("codex") + 55_000;
    const chat = { provider: "codex" as const, session: "example", account: "", cwd: dir };
    const context = { at, used: 80_000n, view: () => ({ band: () => "calm" }) };
    const actor = {
      parent: null,
      model: { id: { text: () => "gpt-6.2-astra" } },
      context,
      last_message_at: at,
      provider: () => chat.provider,
      state: {
        state: "done",
        compacting: false,
        sessionId: () => chat.session,
        directory: () => dir,
        transcriptPath: () => "",
      },
    };
    const runtime: any = { panes: [{ attachment: { actor }, account: () => "" }], conversations: {} };
    let calls = 0;
    const summarize = async () => {
      calls++;
      return "Review the patch.";
    };
    const worker = new Worker(dir, summarize);
    worker.observe(runtime, now);
    worker.observe(runtime, now + 2001);
    for (let i = 0; i < 100 && !saved(dir, chat)?.generated; i++) await Bun.sleep(5);
    expect(saved(dir, chat)?.text).toBe("Review the patch.");
    expect(saved(dir, chat)).toMatchObject({ tokens: 80_000, model: "gpt-6.2-astra" });
    new Worker(dir, summarize).observe(runtime, now + 4000);
    expect(calls).toBe(1);
    context.at = now - lifetime("codex") - 10000;
    actor.last_message_at = context.at;
    worker.observe(runtime, now + 6000);
    for (let i = 0; i < 100 && saved(dir, chat)?.at !== context.at; i++) await Bun.sleep(5);
    expect(saved(dir, chat)?.generated).toBe(false);
    expect(calls).toBe(1);
  } finally {
    if (old === undefined) delete process.env.XDG_STATE_HOME;
    else process.env.XDG_STATE_HOME = old;
    rmSync(dir, { recursive: true, force: true });
  }
});
