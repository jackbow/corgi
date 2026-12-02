import { open } from "node:fs/promises";
import { createHash } from "node:crypto";
import { field, str } from "../json";
import { Line } from "./transcript_line";
import { Reads, Tail } from "./transcript_tail";
import * as peerNotice from "../providers/claude/peer_notice";

import type { Provider } from "./types";
import type { Message, Conversation } from "./conversation_types";
interface RecordLine {
  value: unknown;
  offset: number;
}
interface Ref {
  id: string;
  role: Message["role"];
  name?: string;
  preview?: string;
}
interface Node {
  parent: string;
  refs: Ref[];
}
interface Cached {
  stamp: string;
  prefix: string;
  tail: string;
  size: number;
  mtime: number;
  offset: number;
  lineStart: number;
  line: Line;
  valid: boolean;
  header: { offset: number; line: Line } | null;
  back: Tail | null;
  boot: boolean;
  previewOnly: boolean;
  nodes: Map<string, Node>;
  items: Map<string, Ref>;
  leaf: string;
  refs: Ref[];
  missing: string;
  bodies: Map<string, Message>;
  changed: boolean;
  omitted: number;
  exhausted: boolean;
  version: string;
}
const MAX_TEXT = 16 * 1024,
  PAGE = 20;
const SCAN_BYTES = 8 * 1024 * 1024;
const rows = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
function content(v: unknown): string {
  if (typeof v === "string") return v;
  return rows(v)
    .filter(b => ["text", "input_text", "output_text"].includes(str(b, "type")))
    .map(b => str(b, "text"))
    .join("\n");
}
function userText(text: string): string {
  if (
    /^\s*(?:# AGENTS\.md instructions|<environment_context>|<permissions instructions>|<user_instructions>)/.test(text)
  )
    return "";
  return text.replace(/<system-reminder>[\s\S]*?(?:<\/system-reminder>|$)/g, "").trim();
}
function message(id: string, role: Message["role"], text: string, name?: string): Message {
  const shown = role === "user" ? peerNotice.display(text) : text;
  return {
    id: id.length > 160 ? digest(id) : id,
    role,
    text: shown.slice(0, MAX_TEXT),
    ...(name ? { name: name.slice(0, 128) } : {}),
    ...(shown.length > MAX_TEXT ? { truncated: true } : {}),
  };
}
/** Only canonical response items: event_msg copies are deliberately excluded. */
export function codex(records: RecordLine[], session: string): Message[] | null {
  const head = records[0]?.value;
  if (str(head, "type") !== "session_meta" || str(field(head, "payload"), "id") !== session) return null;
  const out = new Map<string, Message>();
  for (const { value, offset } of records) {
    if (str(value, "type") !== "response_item") continue;
    const p = field(value, "payload"),
      type = str(p, "type"),
      role = str(p, "role");
    const id = str(p, "id") || `${offset}`;
    if (type === "message" && (role === "user" || role === "assistant")) {
      const raw = content(field(p, "content")),
        text = role === "user" ? userText(raw) : raw;
      if (text) out.set(`message:${id}`, message(`message:${id}`, role, text));
    } else if (["function_call", "custom_tool_call", "local_shell_call", "web_search_call"].includes(type)) {
      const call = str(p, "call_id") || id,
        input = field(p, "input") ?? field(p, "arguments") ?? field(p, "action");
      out.set(
        `call:${call}`,
        message(
          `call:${call}`,
          "tool",
          typeof input === "string" ? input : (JSON.stringify(input) ?? ""),
          str(p, "name") || type,
        ),
      );
    } else if (["function_call_output", "custom_tool_call_output"].includes(type)) {
      const call = str(p, "call_id") || id,
        output = field(p, "output");
      out.set(
        `result:${call}`,
        message(`result:${call}`, "tool", typeof output === "string" ? output : content(output), "Result"),
      );
    }
  }
  return [...out.values()];
}
/** Follow the active main conversation leaf, excluding abandoned branches and sidechains. */
export function claude(records: RecordLine[], session: string): Message[] | null {
  const nodes = new Map<string, unknown>();
  let leaf = "";
  for (const { value } of records) {
    if (str(value, "sessionId") !== session || field(value, "isSidechain") === true) continue;
    const id = str(value, "uuid");
    if (!id) continue;
    nodes.set(id, value);
    if (["user", "assistant"].includes(str(value, "type"))) leaf = id;
  }
  if (!leaf) return null;
  const chain: unknown[] = [],
    seen = new Set<string>();
  while (leaf && !seen.has(leaf)) {
    seen.add(leaf);
    const v = nodes.get(leaf);
    if (!v) break;
    chain.push(v);
    leaf = str(v, "parentUuid");
  }
  const out = new Map<string, Message>();
  for (const v of chain.reverse()) {
    const role = str(v, "type");
    if ((role !== "user" && role !== "assistant") || field(v, "isCompactSummary") === true) continue;
    const body = field(v, "message"),
      blocks = field(body, "content"),
      uuid = str(v, "uuid");
    if (typeof blocks === "string") {
      const text = role === "user" ? userText(blocks) : blocks;
      if (text) out.set(uuid, message(uuid, role, text));
      continue;
    }
    rows(blocks).forEach((block, i) => {
      const type = str(block, "type"),
        id = `${uuid}:${i}`;
      if (type === "text") {
        const text = role === "user" ? userText(str(block, "text")) : str(block, "text");
        if (text) out.set(id, message(id, role, text));
      }
      if (type === "tool_use")
        out.set(id, message(id, "tool", JSON.stringify(field(block, "input")), str(block, "name")));
      if (type === "tool_result") out.set(id, message(id, "tool", content(field(block, "content")), "Result"));
    });
  }
  return [...out.values()];
}
const empty = (availability: Conversation["availability"], version = ""): Conversation => ({
  availability,
  version,
  messages: [],
  before: null,
  after: null,
  more: false,
});
const digest = (v: string | Buffer) => createHash("sha256").update(v).digest("hex").slice(0, 24);

/** A bounded recent window, seeded from the tail and then updated from appended records. */
export class Reader {
  constructor(private scanBytes = SCAN_BYTES) {}
  private cache = new Map<string, Cached>();
  private pending = new Map<string, Promise<Conversation>>();
  private queues = new Map<string, Promise<unknown>>();
  read(file: string, provider: Provider, session: string, cursor = "", direction: "before" | "after" = "before") {
    return this.request(file, provider, session, cursor, direction);
  }
  preview(file: string, provider: Provider, session: string) {
    return this.request(file, provider, session, "", "preview");
  }
  private request(
    file: string,
    provider: Provider,
    session: string,
    cursor: string,
    direction: "before" | "after" | "preview",
  ) {
    const key = JSON.stringify([file, provider, session, cursor, direction]);
    const pending = this.pending.get(key);
    if (pending) return pending;
    const result = (this.queues.get(file) ?? Promise.resolve())
      .catch(() => {})
      .then(() => this.load(file, provider, session, cursor, direction))
      .finally(() => {
        this.pending.delete(key);
        if (this.queues.get(file) === result) this.queues.delete(file);
      });
    this.pending.set(key, result);
    this.queues.set(file, result);
    return result;
  }
  private enough(c: Cached) {
    return c.refs.length >= (c.previewOnly ? 1 : PAGE);
  }
  private index(
    c: Cached,
    value: unknown,
    provider: Provider,
    session: string,
    offset: number,
    truncated: boolean,
    backwards = false,
  ) {
    let messages: Message[];
    const uuid = str(value, "uuid"),
      parent = str(value, "parentUuid"),
      main = ["user", "assistant"].includes(str(value, "type"));
    if (provider === "codex") {
      messages = codex(
        [
          { value: { type: "session_meta", payload: { id: session } }, offset: 0 },
          { value, offset },
        ],
        session,
      )!;
    } else {
      if (str(value, "sessionId") !== session || field(value, "isSidechain") === true || !uuid) return;
      if (backwards && (c.leaf ? uuid !== c.missing : !main)) return;
      messages = claude([{ value, offset }], session) ?? [];
      if (!backwards || !c.leaf) {
        if (main) {
          c.leaf = uuid;
          c.valid = true;
          c.exhausted = false;
        }
      }
    }
    if (c.previewOnly) {
      const assistant = messages.filter(m => m.role === "assistant");
      messages = assistant.length
        ? [
            {
              ...assistant.at(-1)!,
              text: assistant
                .map(m => m.text)
                .join(" ")
                .replace(/\s+/g, " ")
                .trim()
                .slice(0, 320),
            },
          ]
        : [];
    }
    const refs: Ref[] = [];
    for (const m of messages.slice(-PAGE)) {
      if (backwards && provider === "codex" && c.items.has(m.id)) continue;
      if (!c.previewOnly) {
        c.bodies.delete(m.id);
        c.bodies.set(m.id, { ...m, ...(truncated ? { truncated: true } : {}) });
      }
      refs.push({
        id: m.id,
        role: m.role,
        name: m.name,
        ...(m.role === "assistant" ? { preview: m.text.replace(/\s+/g, " ").trim().slice(0, 320) } : {}),
      });
    }
    if (provider === "codex") {
      if (backwards) c.items = new Map([...refs.map(ref => [ref.id, ref] as const), ...c.items]);
      else for (const ref of refs) c.items.set(ref.id, ref);
    } else if (backwards && !refs.length && uuid !== c.leaf) {
      // Empty ancestors need only connect their child to the next parent.
      for (const node of c.nodes.values()) if (node.parent === uuid) node.parent = parent;
    } else c.nodes.set(uuid, { parent, refs });
    c.changed = true;
    this.order(c, provider);
    if (provider === "codex") c.items = new Map(c.refs.map(ref => [ref.id, ref]));
    const ids = new Set(c.refs.map(ref => ref.id));
    for (const id of c.bodies.keys()) if (!ids.has(id)) c.bodies.delete(id);
  }
  private order(c: Cached, provider: Provider) {
    if (!c.changed) return;
    if (provider === "codex") c.refs = [...c.items.values()];
    else {
      const chain: Node[] = [],
        seen = new Set<string>();
      let leaf = c.leaf,
        count = 0;
      while (leaf && !seen.has(leaf) && count < (c.previewOnly ? 1 : PAGE)) {
        const node = c.nodes.get(leaf);
        if (!node) break;
        seen.add(leaf);
        chain.push(node);
        count += node.refs.length;
        leaf = node.parent;
      }
      c.missing = seen.has(leaf) ? "" : leaf;
      c.refs = chain.reverse().flatMap(n => n.refs);
    }
    c.refs = c.refs.slice(-(c.previewOnly ? 1 : PAGE));
    c.changed = false;
  }
  private compact(c: Cached, provider: Provider) {
    this.order(c, provider);
    if (provider === "codex") c.items = new Map(c.refs.map(ref => [ref.id, ref]));
    else {
      const nodes = new Map<string, Node>(),
        seen = new Set<string>();
      let leaf = c.leaf,
        child: Node | undefined,
        count = 0;
      while (leaf && !seen.has(leaf) && count < (c.previewOnly ? 1 : PAGE)) {
        seen.add(leaf);
        const node = c.nodes.get(leaf);
        if (!node) break;
        const next = { ...node, refs: node.refs.slice(-(c.previewOnly ? 1 : PAGE)) };
        if (next.refs.length || !child) {
          nodes.set(leaf, next);
          child = next;
          count += next.refs.length;
        } else child.parent = next.parent;
        leaf = next.parent;
      }
      c.nodes = nodes;
    }
    const ids = new Set(c.refs.map(ref => ref.id));
    for (const id of c.bodies.keys()) if (!ids.has(id)) c.bodies.delete(id);
    c.changed = true;
    this.order(c, provider);
  }
  private async load(
    file: string,
    provider: Provider,
    session: string,
    cursor: string,
    direction: "before" | "after" | "preview",
  ): Promise<Conversation> {
    if (!file || !session) return empty("unavailable");
    const handle = await open(file, "r").catch(() => null);
    if (!handle) return empty("unavailable");
    const key = JSON.stringify([file, provider, session]);
    try {
      const stat = await handle.stat();
      if (!stat.isFile()) return empty("unavailable");
      const prefixBuffer = Buffer.alloc(Math.min(stat.size, 256));
      await handle.read(prefixBuffer, 0, prefixBuffer.length, 0);
      const stamp = `${stat.dev}:${stat.ino}:${stat.birthtimeMs}`,
        prefix = prefixBuffer.toString("hex");
      let c = this.cache.get(key);
      const tailBuffer = Buffer.alloc(Math.min(c?.offset ?? 0, 256));
      if (tailBuffer.length) await handle.read(tailBuffer, 0, tailBuffer.length, c!.offset - tailBuffer.length);
      if (
        !c ||
        c.stamp !== stamp ||
        stat.size < c.size ||
        !prefix.startsWith(c.prefix) ||
        tailBuffer.toString("hex") !== c.tail ||
        (stat.size === c.size && stat.mtimeMs !== c.mtime) ||
        c.previewOnly !== (direction === "preview")
      ) {
        c = {
          stamp,
          prefix,
          tail: "",
          size: stat.size,
          mtime: stat.mtimeMs,
          offset: 0,
          lineStart: 0,
          line: new Line(),
          valid: false,
          header: provider === "codex" ? { offset: 0, line: new Line() } : null,
          back: new Tail(stat.size),
          boot: true,
          previewOnly: direction === "preview",
          nodes: new Map(),
          items: new Map(),
          leaf: "",
          refs: [],
          missing: "",
          bodies: new Map(),
          changed: false,
          omitted: 0,
          exhausted: false,
          version: digest(stamp + prefix + stat.mtimeMs),
        };
      }
      this.cache.delete(key);
      this.cache.set(key, c);
      while (this.cache.size > 4) this.cache.delete(this.cache.keys().next().value!);
      const reads = new Reads(this.scanBytes);
      let paused = false;
      while (c.header) {
        if (c.header.offset >= stat.size) {
          paused = true;
          break;
        }
        const bytes = await reads.read(handle, c.header.offset, Math.min(4096, stat.size - c.header.offset));
        if (!bytes) {
          paused = true;
          break;
        }
        const newline = bytes.indexOf(10);
        for (const byte of newline < 0 ? bytes : bytes.subarray(0, newline)) c.header.line.push(byte);
        c.header.offset += newline < 0 ? bytes.length : newline + 1;
        if (newline >= 0) {
          const value = c.header.line.value();
          c.valid = str(value, "type") === "session_meta" && str(field(value, "payload"), "id") === session;
          c.header = null;
          if (!c.valid) return empty("unavailable");
        }
      }
      const backward = async () => {
        const back = c!.back!;
        while (!this.enough(c!)) {
          const record = await back.next(handle, reads);
          if (record === undefined) return false;
          if (record === null) {
            c!.exhausted = true;
            break;
          }
          if (record.line.omitted) c!.omitted++;
          else this.index(c!, record.value, provider, session, record.offset, record.line.truncated, true);
        }
        if (c!.boot) {
          c!.offset = c!.lineStart = back.lastEnd;
          c!.boot = false;
        }
        c!.back = null;
        this.compact(c!, provider);
        return true;
      };
      if (!paused && c.back) paused = !(await backward());
      while (!paused && c.offset < stat.size) {
        const bytes = await reads.read(handle, c.offset, stat.size - c.offset);
        if (!bytes) {
          paused = true;
          break;
        }
        for (let i = 0; i < bytes.length; i++) {
          if (bytes[i] !== 10) c.line.push(bytes[i]);
          else {
            const end = c.offset + i + 1;
            if (c.line.omitted) c.omitted++;
            else this.index(c, c.line.value(), provider, session, c.lineStart, c.line.truncated);
            c.line = new Line();
            c.lineStart = end;
          }
        }
        c.offset += bytes.length;
        this.compact(c, provider);
      }
      if (!paused && provider === "claude" && c.missing && !this.enough(c) && !c.exhausted) {
        c.back = new Tail(c.lineStart);
        paused = !(await backward());
      }
      const final = await handle.stat();
      if (final.size < stat.size || (final.size === stat.size && final.mtimeMs !== stat.mtimeMs)) {
        this.cache.delete(key);
        return empty("replaced", c.version);
      }
      const tail = Buffer.alloc(Math.min(c.offset, 256));
      if (tail.length) await handle.read(tail, 0, tail.length, c.offset - tail.length);
      c.tail = tail.toString("hex");
      c.size = stat.size;
      c.mtime = stat.mtimeMs;
      c.prefix = prefix;
      if (paused)
        return {
          ...empty("indexing", c.version),
          progress: { read: c.back ? stat.size - c.back.position : c.offset, total: stat.size },
        };
      if (!c.valid) return empty("unavailable");
      if (direction === "preview") {
        const last = c.refs.at(-1);
        return {
          ...empty("available", c.version),
          messages: last ? [{ id: last.id, role: "assistant", text: last.preview ?? "" }] : [],
        };
      }
      let index = c.refs.length;
      if (cursor) {
        const split = cursor.indexOf(":");
        index = c.refs.findIndex(ref => ref.id === cursor.slice(split + 1));
        if (cursor.slice(0, split) !== c.version || index < 0) return empty("replaced", c.version);
      }
      const refs = cursor && direction === "after" ? c.refs.slice(index) : c.refs.slice(0, index);
      return {
        availability: "available",
        version: c.version,
        messages: refs.map(
          ref =>
            c.bodies.get(ref.id) ?? {
              id: ref.id,
              role: ref.role,
              name: ref.name,
              text: "This record is too large to preview. Read its full contents on your Mac.",
              truncated: true,
            },
        ),
        before: null,
        after: refs.length ? `${c.version}:${refs.at(-1)!.id}` : cursor || null,
        more: false,
        ...(c.omitted ? { omitted: c.omitted } : {}),
      };
    } catch {
      this.cache.delete(key);
      return empty("unavailable");
    } finally {
      await handle.close();
    }
  }
}
