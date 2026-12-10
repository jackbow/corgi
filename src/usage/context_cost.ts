import { lookup } from "./prices";

export function baseline(provider: "claude" | "codex") {
  return provider === "claude" ? 33_000 : 21_200;
}

// Standard uncached input rates in USD per million tokens. Long-context rates
// and newer model overrides come from LiteLLM's model_prices_and_context_window.json.
export function inputCost(model: string, tokens: number): string {
  if (!Number.isSafeInteger(tokens) || tokens <= 0 || !model) return "";
  const id = model
    .split("/")
    .at(-1)!
    .split("#")[0]
    .replace(/\[1m\]$/i, "")
    .replace(/-(?:low|medium|high|xhigh)$/, "")
    .replace(/-(?:20\d{6})$/, "");
  const known = lookup(model) ?? lookup(id);
  let rate = known ? Number(known.input) / 1000 : undefined;
  if (id === "claude-fable-5-2") rate = 8;
  if (id === "claude-haiku-5-5" && tokens > 100_000) rate = 0.5;
  if (rate === undefined) return "";
  if (/^gpt-6(?:\.[12])?-(?:astra|sol|terra|luna)$/.test(id) && tokens > 272_000) rate *= 2;
  const usd = (tokens * rate) / 1_000_000;
  return usd > 0 && usd < 0.01 ? "<$0.01" : "$" + usd.toFixed(2);
}

export function handoffFigures(provider: "claude" | "codex", model: string, total: number, summary: string) {
  const base = baseline(provider);
  const fresh = Math.ceil(Buffer.byteLength(summary) / 4);
  const figure = (label: string, cost: string, tokens: string) =>
    [label, cost, tokens && "· " + tokens + " tokens"].filter(Boolean).join(" ");
  return [
    figure("Resume", inputCost(model, total), total > 0 ? Math.max(0, total - base).toLocaleString("en-US") : "—"),
    figure("Fresh", inputCost(model, base + fresh), "~" + fresh.toLocaleString("en-US")),
  ];
}
