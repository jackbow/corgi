import { Database } from "bun:sqlite";
import { existsSync, mkdirSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { Args, id } from "./cli";
import { stringify } from "./json";
import { run as execute } from "./subprocess";
import type { Daemon } from "./rpc_http";
import { decode, type Task } from "./task_registry";
import { displayWidth, ellipsis } from "./text";

const kinds = { meeting: "Meeting prep", daily: "Daily review", direction: "Strategy", sweep: "Wiki cleanup" };
type Brief = { kind: keyof typeof kinds; title: string; session: string; ready: string };
export type Item = {
  kind: string;
  topic: string;
  completed: number;
  opened: boolean | null;
  chat: { provider: "codex"; session: string; workspace: number };
};
const clean = (s: string) => s.replace(/[\x00-\x1f\x7f-\x9f]/g, " ").trim();
const folder = join(process.env.XDG_STATE_HOME || join(homedir(), ".local", "state"), "corgi", "inbox");
const valid = (id: string) => /^[a-zA-Z0-9_-]{1,128}$/.test(id);

export class Visits {
  private last = "";
  constructor(private dir = folder) {}
  observe(workspace: string, session: string) {
    if (!["briefs", "pr-review"].includes(workspace) || !valid(session) || session === this.last) return;
    this.last = session;
    try {
      mkdirSync(this.dir, { recursive: true, mode: 0o700 });
      writeFileSync(join(this.dir, session + ".seen"), "", { flag: "wx", mode: 0o600 });
    } catch {
      /* Another viewer may already have recorded the visit. */
    }
  }
  reader() {
    let since = Infinity;
    try {
      mkdirSync(this.dir, { recursive: true, mode: 0o700 });
      since = statSync(this.dir).birthtimeMs || Infinity;
    } catch {}
    return (session: string, at: number) =>
      valid(session) && existsSync(join(this.dir, session + ".seen")) ? true : at >= since ? false : null;
  }
}
export const visits = new Visits();
export function briefs(file: string): Brief[] {
  if (!existsSync(file)) return [];
  const db = new Database(file, { readonly: true });
  try {
    return db
      .query<Brief, []>(
        `SELECT r.kind,r.title,r.session,min(h.at) ready FROM runs r
     JOIN history h ON r.id=h.run WHERE h.status='ready' AND r.session IS NOT NULL
     AND r.kind IN ('meeting','daily','direction','sweep') GROUP BY r.id ORDER BY r.id DESC`,
      )
      .all();
  } finally {
    db.close();
  }
}
type Review = { repo: string; number: string; session: string; completed: number };
export async function titles(requests: Review[], run = execute): Promise<string[]> {
  if (!requests.length) return [];
  const query =
    "{" +
    requests
      .map(
        ({ repo, number }, i) =>
          "p" +
          i +
          ':repository(owner:"Whatnot-Inc",name:' +
          JSON.stringify(repo) +
          "){pullRequest(number:" +
          number +
          "){title}}",
      )
      .join(" ") +
    "}";
  try {
    const reply = await run(
      ["gh", "api", "graphql", "--hostname", "github.com", "--cache", "24h", "-f", "query=" + query],
      { timeout_ms: 4000 },
    );
    const data = JSON.parse(reply.stdout.toString()).data;
    return requests.map((_, i) => {
      const label = data?.["p" + i]?.pullRequest?.title;
      return typeof label === "string" ? label : "";
    });
  } catch {
    return [];
  }
}
export async function items(
  tasks: Task[],
  runs: Brief[],
  workspaces: { id: number; name: string }[],
  opened: ReturnType<Visits["reader"]>,
  lookup: (requests: Review[]) => Promise<string[]>,
  workspace = 0,
) {
  const rows = new Map<string, Item>();
  function add(ws: number, session: string, kind: string, topic: string, completed: number) {
    if (!valid(session) || !Number.isFinite(completed) || !ws || (workspace && workspace !== ws) || rows.has(session))
      return;
    rows.set(session, {
      kind,
      topic: clean(topic),
      completed,
      opened: opened(session, completed),
      chat: { provider: "codex", session, workspace: ws },
    });
  }
  const ws = (name: string) => workspaces.find(w => w.name === name)?.id ?? 0;
  for (const run of runs) {
    const topic = run.title.split(" · ").slice(1).join(" · ");
    add(ws("briefs"), run.session, kinds[run.kind], topic || run.title, Date.parse(run.ready));
  }
  const review = ws("pr-review");
  const reviews: Review[] = [];
  for (const t of tasks) {
    if (
      t.workspace !== review ||
      t.state !== "completed" ||
      t.identity?.provider !== "codex" ||
      (workspace && workspace !== review)
    )
      continue;
    const m = /^review-Whatnot-Inc-([\w.-]+)-([1-9]\d*)-[a-f0-9]{8}$/i.exec(t.name);
    if (!m) continue;
    reviews.push({ repo: m[1], number: m[2], session: t.identity.session, completed: t.updated });
  }
  const labels = await lookup(reviews);
  reviews.forEach(({ repo, number, session, completed }, i) =>
    add(review, session, "PR review", "#" + number + " " + (labels[i] || repo), completed),
  );
  return [...rows.values()].sort((a, b) => b.completed - a.completed);
}
export async function load(daemon: Daemon, workspace = 0) {
  const [{ snapshot }, { result }] = await Promise.all([
    daemon.call("task.list", { workspace }),
    daemon.call("session.list"),
  ]);
  const runs = briefs(join(homedir(), "wiki/.daily/automations.sqlite"));
  return items(decode(snapshot).tasks, runs, result.workspaces, visits.reader(), titles, workspace);
}
export function time(ms: number) {
  const d = new Date(ms),
    two = (v: number) => String(v).padStart(2, "0");
  return (
    d.toLocaleString("en-US", { month: "short" }) +
    " " +
    String(d.getDate()).padStart(2) +
    " " +
    two(d.getHours()) +
    ":" +
    two(d.getMinutes())
  );
}
export function marker(i: Item) {
  return i.opened === null ? "?" : i.opened ? "○" : "●";
}
export function summary(i: Item, width: number) {
  const left = marker(i) + "  " + i.kind.padEnd(14),
    right = time(i.completed);
  const topic = ellipsis(i.topic, Math.max(0, width - left.length - right.length - 2));
  return left + topic + " ".repeat(Math.max(2, width - left.length - right.length - displayWidth(topic))) + right;
}
export async function run(daemon: Daemon, words: string[]) {
  const args = new Args(words),
    workspace = args.option("workspace"),
    limit = id(args.option("limit") ?? "20"),
    json = args.flag("json");
  args.end();
  const rows = (await load(daemon, workspace === null ? 0 : id(workspace))).slice(0, limit);
  if (json) return void process.stdout.write(stringify({ items: rows }) + "\n");
  if (!rows.length) return void process.stdout.write("Inbox empty\n");
  const width = Math.max(48, Math.min(120, process.stdout.columns || 96));
  process.stdout.write("● New   ○ Opened   ? Unknown\n");
  for (const i of rows) process.stdout.write(summary(i, width) + "\n");
}
