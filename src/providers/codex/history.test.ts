import { test, expect } from "bun:test";
import { tail } from "./history";
const lines = (...v: any[]) => v.map(x => JSON.stringify(x)).join("\n") + "\n";
test("a Codex rollout tail yields the last typed prompt and an abort", () => {
  const message = (text: string) => ({
      type: "response_item",
      payload: {
        type: "message",
        role: "user",
        content: [{ type: "input_text", text }],
      },
    }),
    t = lines(message("# AGENTS.md instructions"), message("why is it slow?"), {
      type: "event_msg",
      payload: { type: "turn_aborted" },
    });
  expect(tail(t)).toEqual({ last: "why is it slow?", interrupted: true, updated_at: 0 });
  expect(tail(t + lines(message("try again")))).toEqual({
    last: "try again",
    interrupted: false,
    updated_at: 0,
  });
});

test("Codex history dates the last conversation message and ignores later bookkeeping", () => {
  const message = { type: "response_item", payload: { type: "message", role: "assistant", content: [] } };
  const time = "2026-12-08T11:00:00Z";
  const t = tail(lines({ ...message, timestamp: time }, { type: "turn_context", timestamp: "2026-12-09T10:00:00Z" }));
  expect(t.updated_at).toBe(Date.parse(time) / 1000);
});
