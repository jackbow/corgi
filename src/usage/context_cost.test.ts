import { expect, test } from "bun:test";
import { handoffFigures, inputCost } from "./context_cost";
test("conversation token counts exclude the base and both input costs include it once", () => {
  expect(handoffFigures("codex", "gpt-6.2-astra", 80_000, "x".repeat(4000))).toEqual([
    "Resume $0.64 · 58,800 tokens",
    "Fresh $0.18 · ~1,000 tokens",
  ]);
  expect(handoffFigures("claude", "claude-opus-5-5", 30_000, "test")).toEqual([
    "Resume $0.12 · 0 tokens",
    "Fresh $0.13 · ~1 tokens",
  ]);
  expect(handoffFigures("codex", "", 0, "test")[0]).toBe("Resume · — tokens");
  expect(inputCost("gpt-6.2-astra", 272_001)).toBe("$4.35");
});
