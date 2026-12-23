import { shellQuote } from "./os";
import { Args, id } from "./cli";
import { stringify } from "./json";
import { Provider } from "./providers";
import type { Daemon } from "./rpc_http";
import { decode, stopped, type Task } from "./task_registry";
import { inputCost } from "./usage/context_cost";

type Chat = {
  workspace: number;
  model: string;
  context: { used: number; window: number; at: number };
  usage: { known: boolean; partial: boolean; tokens: { input: number; output: number } };
  agent: {
    provider: Provider | null;
    session: string;
    state: string;
    attention: string;
    name: string;
    last_message_at: number;
    activity: string;
    recent_activity: string;
    pull_requests: { url: string }[];
  };
};
export type Item = {
  task: string | null;
  workspace: number;
  name: string;
  status: string;
  updated: number;
  elapsed: number | null;
  evidence: string;
  resources: string;
  chat: { provider: Provider; session: string } | null;
};
const clean = (s: string) => s.replace(/[\x00-\x1f\x7f-\x9f]/g, " ").trim();
function resources(c?: Chat) {
  if (!c) return "";
  const { context, usage, model } = c,
    parts: string[] = [];
  if (context.at && context.window) {
    parts.push("context " + context.used + "/" + context.window);
    const cost = inputCost(model, Number(context.used));
    if (cost) parts.push("cold input ~" + cost);
  }
  if (usage.known)
    parts.push(
      (usage.partial ? "partial " : "") + "chat tokens " + usage.tokens.input + " in, " + usage.tokens.output + " out",
    );
  return parts.join(" · ");
}
function activity(c: Chat) {
  const a = c.agent;
  return clean([a.recent_activity || a.activity, a.pull_requests.at(-1)?.url].filter(Boolean).join(" · ")).slice(
    0,
    320,
  );
}
export function items(tasks: Task[], chats: Chat[], now: number, workspace = 0) {
  const rows: Item[] = [],
    byChat = new Map<string, Chat>(),
    seen = new Map<string, number>();
  for (const c of chats) {
    const a = c.agent,
      key = a.provider + ":" + a.session;
    if (a.session && a.provider && (!byChat.has(key) || byChat.get(key)!.agent.last_message_at < a.last_message_at))
      byChat.set(key, c);
  }
  for (const t of tasks) {
    if (workspace && t.workspace !== workspace) continue;
    const identity = t.kind === "agent" ? t.identity : null,
      key = identity?.provider + ":" + identity?.session;
    if (identity) seen.set(key, Math.max(seen.get(key) ?? 0, t.updated));
    if (!stopped(t.state) || t.state === "cancelled") continue;
    const c = byChat.get(key);
    const evidence = [
      t.reason,
      t.exit_code === null ? "" : "exit " + t.exit_code,
      clean(t.output.slice(-300)),
      c && c.agent.last_message_at <= t.updated ? activity(c) : "",
    ]
      .filter(Boolean)
      .join(" · ");
    rows.push({
      task: "task:" + t.id,
      workspace: t.workspace,
      name: clean(t.name || t.kind),
      status: t.state,
      updated: t.updated,
      elapsed: Math.max(0, (t.state === "blocked" ? now : t.updated) - t.created),
      evidence: clean(evidence),
      resources: resources(c),
      chat: identity?.session ? { provider: identity.provider, session: identity.session } : null,
    });
  }
  for (const [key, c] of byChat) {
    const a = c.agent,
      updated = a.last_message_at,
      provider = Provider.parse(a.provider);
    if (
      !provider ||
      (workspace && workspace !== c.workspace) ||
      updated < now - 7 * 86400000 ||
      updated <= (seen.get(key) ?? 0)
    )
      continue;
    if (a.attention === "none" && a.state !== "done" && a.state !== "blocked" && a.state !== "idle") continue;
    rows.push({
      task: null,
      workspace: c.workspace,
      name: clean(a.name || provider),
      status: a.attention === "none" ? a.state : a.attention,
      updated,
      elapsed: null,
      evidence: activity(c),
      resources: resources(c),
      chat: { provider, session: a.session },
    });
  }
  return rows.sort((a, b) => b.updated - a.updated);
}
export async function load(daemon: Daemon, workspace = 0) {
  const [{ snapshot }, { result }] = await Promise.all([
    daemon.call("task.list", { workspace }),
    daemon.call("session.list"),
  ]);
  return items(decode(snapshot).tasks, result.conversations, Date.now(), workspace);
}
export function summary(i: Item) {
  return [i.task, "ws:" + i.workspace, i.status, i.elapsed === null ? "" : Math.round(i.elapsed / 1000) + "s", i.name]
    .filter(Boolean)
    .join("  ");
}
export async function run(daemon: Daemon, words: string[]) {
  const args = new Args(words),
    workspace = args.option("workspace"),
    limit = id(args.option("limit") ?? "20"),
    json = args.flag("json");
  args.end();
  const rows = (await load(daemon, workspace === null ? 0 : id(workspace))).slice(0, limit);
  if (json) return void process.stdout.write(stringify({ items: rows }) + "\n");
  if (!rows.length) process.stdout.write("Inbox empty\n");
  for (const i of rows) {
    const open = i.chat ? "corgi resume " + i.chat.provider + " " + shellQuote(i.chat.session) : "";
    process.stdout.write(
      [
        summary(i),
        new Date(i.updated).toISOString(),
        i.evidence,
        i.resources,
        i.task ? "corgi task get " + i.task : "",
        open,
      ]
        .filter(Boolean)
        .join("\n  ") + "\n",
    );
  }
}
