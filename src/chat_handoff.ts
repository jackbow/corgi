//! A short, private continuation note for a conversation whose prompt cache is about to expire.
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { atomicWrite } from "./os";
import { getLogger } from "./log";
import { resolve } from "./discovery";
import { readAt, records } from "./launch/history";
import { stat } from "node:fs/promises";
import type { Runtime } from "./runtime";

const exec = promisify(execFile);
const log = getLogger("chat_handoff");
export type Provider = "claude" | "codex";
export type Chat = { provider: Provider; session: string; account: string; cwd: string };
type Usage = { tokens?: number; model?: string };
export type Note = Usage & { at: number; expires: number; text: string; generated: boolean };
const minute = 60_000;
export const lifetime = (provider: Provider) => (provider === "claude" ? 60 : 30) * minute;
export function due(now: number, at: number, expires: number, high: boolean) {
  return at > 0 && now >= at && now < expires && (high || now >= expires - minute);
}
const request =
  "Write a handoff for someone revisiting this conversation. Use only information already in the chat. Do not call tools or act on earlier requests. Scale detail to the conversation. For a substantial thread, explain the goal and current state, decisions and their rationale, work completed and how it was verified, failures or open questions, and concrete next steps. Preserve exact relevant paths, links, commands, errors and user constraints. Distinguish verified results from suggestions. Use short labeled sections where helpful. Keep simple conversations brief. Omit secrets.";
function file(socket: string, chat: Chat) {
  const key = createHash("sha256")
    .update(JSON.stringify([socket, chat.provider, chat.account, chat.session]))
    .digest("hex");
  return join(
    process.env.XDG_STATE_HOME || join(homedir(), ".local", "state"),
    "corgi",
    "chat-handoffs",
    key + ".json",
  );
}
export function saved(socket: string, chat: Chat): Note | null {
  try {
    const n = JSON.parse(readFileSync(file(socket, chat), "utf8"));
    return Number.isFinite(n.at) && Number.isFinite(n.expires) && typeof n.text === "string" ? n : null;
  } catch {
    return null;
  }
}
function clearMarker(socket: string, chat: Chat, at: number) {
  return file(socket, chat) + "." + at + ".cleared";
}
export function clear(socket: string, chat: Chat, at: number) {
  atomicWrite(clearMarker(socket, chat, at), "");
}
export function cleared(socket: string, chat: Chat, at: number) {
  return existsSync(clearMarker(socket, chat, at));
}
function clean(value: string) {
  return value
    .replace(/[\x00-\x09\x0b-\x1f\x7f-\x9f]/g, " ")
    .trim()
    .slice(0, 6000);
}
export function localText(lines: any[]) {
  let recap = "",
    reply = "";
  for (const line of lines) {
    const p = line.payload;
    if (line.subtype === "away_summary" && typeof line.content === "string") recap = line.content;
    if (line.type === "compacted" && typeof p?.message === "string" && p.message) recap = p.message;
    if (line.isCompactSummary && typeof line.message?.content === "string") recap = line.message.content;
    if (
      line.type === "response_item" &&
      p?.type === "message" &&
      p.role === "assistant" &&
      p.phase === "final_answer" &&
      Array.isArray(p.content)
    ) {
      const text = p.content
        .filter((b: any) => b?.type === "output_text" && typeof b.text === "string")
        .map((b: any) => b.text)
        .join("\n");
      if (text) reply = text;
    }
    if (p?.type === "task_complete" && typeof p.last_agent_message === "string") reply = p.last_agent_message;
    if (line.type === "assistant" && Array.isArray(line.message?.content)) {
      const text = line.message.content
        .filter((b: any) => b.type === "text")
        .map((b: any) => b.text)
        .join("\n");
      if (text) reply = text;
    }
  }
  return clean([recap && recap.slice(0, 2200), reply && reply.slice(0, 3500)].filter(Boolean).join("\n\n"));
}
async function fallback(path: string) {
  try {
    const size = (await stat(path)).size,
      start = Math.max(0, size - 512 * 1024);
    return localText(records(await readAt(path, start, size - start), start > 0));
  } catch {
    return "";
  }
}
export function sideArgs(chat: Chat) {
  if (chat.provider === "claude")
    return [
      "--print",
      "--resume",
      chat.session,
      "--fork-session",
      "--no-session-persistence",
      "--permission-mode",
      "dontAsk",
      "--max-turns",
      "1",
      "--output-format",
      "text",
      request,
    ];
  return [
    "-a",
    "never",
    "exec",
    "-s",
    "read-only",
    "--skip-git-repo-check",
    "--ephemeral",
    "fork",
    chat.session,
    request,
  ];
}
async function side(chat: Chat, expires: number) {
  const bin = await resolve(chat.provider, chat.cwd);
  if (Date.now() >= expires) return "";
  const account = chat.provider === "claude" ? "CLAUDE_CONFIG_DIR" : "CODEX_HOME";
  const env = { ...process.env };
  delete env.CORGI_PANE;
  if (chat.account) env[account] = chat.account;
  const result = exec(bin, sideArgs(chat), {
    cwd: chat.cwd,
    env,
    timeout: 90_000,
    maxBuffer: 1024 * 1024,
  });
  result.child.stdin?.end();
  return clean((await result).stdout);
}
export class Worker {
  private readonly tracked = new Map<
    string,
    { chat: Chat; usage: Usage; at: number; path: string; high: boolean; attempted: boolean }
  >();
  private last = 0;
  constructor(
    private socket: string,
    private summarize = side,
  ) {}
  observe(runtime: Runtime, now: number) {
    if (now - this.last < 2000) return;
    this.last = now;
    const visible = new Set<string>();
    for (const pane of runtime.panes) {
      const actor = pane.attachment.actor;
      if (!actor || pane.hidden || actor.parent !== null) continue;
      const provider = actor.provider(),
        session = actor.state.sessionId();
      if ((provider !== "claude" && provider !== "codex") || !session) continue;
      const account = pane.account(),
        key = JSON.stringify([provider, account, session]);
      visible.add(key);
      if (actor.state.compacting || !["idle", "done"].includes(actor.state.state)) {
        this.tracked.delete(key);
        continue;
      }
      const at = Math.max(actor.context.at, actor.last_message_at);
      if (at <= 0 || this.tracked.get(key)?.at === at) continue;
      this.tracked.set(key, {
        chat: { provider, account, session, cwd: actor.state.directory() || pane.cwd },
        at,
        usage: { tokens: Number(actor.context.used), model: actor.model.id.text() },
        path: actor.state.transcriptPath(),
        high: actor.context.view(runtime.conversations.compaction_points).band() === "high",
        attempted: false,
      });
    }
    for (const [key, item] of this.tracked) {
      const { chat, at, high, path } = item,
        expires = at + lifetime(chat.provider);
      if (item.attempted) {
        if (!visible.has(key) && now > expires + 2 * minute) this.tracked.delete(key);
        continue;
      }
      if (now < expires - minute && !high) continue;
      item.attempted = true;
      if (saved(this.socket, chat)?.at === at) continue;
      const current = () => this.tracked.get(key) === item;
      void this.capture(
        chat,
        item.usage,
        at,
        expires,
        due(now, at, expires, high),
        path,
        current,
        !visible.has(key),
      ).catch(() => log.info("Could not save conversation handoff", { provider: chat.provider }));
    }
  }
  private async capture(
    chat: Chat,
    usage: Usage,
    at: number,
    expires: number,
    warm: boolean,
    path: string,
    current: () => boolean,
    detached: boolean,
  ) {
    if (detached) {
      // A session reopened outside Corgi may have advanced on its own.
      const modified = await stat(path).catch(() => null);
      if (!modified || modified.mtimeMs > at + 60_000) return;
    }
    const text = await fallback(path);
    if (!current()) return;
    const dst = file(this.socket, chat);
    atomicWrite(dst, JSON.stringify({ ...usage, at, expires, text, generated: false }));
    if (!warm || Date.now() >= expires) return;
    const summary = await this.summarize(chat, expires).catch(() => {
      log.info("Side conversation failed; keeping local excerpt", { provider: chat.provider });
      return "";
    });
    if (summary && current() && saved(this.socket, chat)?.at === at)
      atomicWrite(dst, JSON.stringify({ ...usage, at, expires, text: summary, generated: true }));
  }
}
