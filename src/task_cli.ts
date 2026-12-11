import { Args, conversationTarget, messaged, openConversation } from "./cli";
import * as cli_session from "./cli_session";
import * as agentOrder from "./agent_order";
import * as rpc from "./rpc";
import type { Daemon } from "./rpc_http";
import type { RequestInput } from "./protocol";
import * as tasks from "./task_registry";
import * as json from "./json";
import * as errors from "./errors";

type Common = { json: boolean; timeout: number; workspace: number; caller: number };
type Invocation = Common &
  (
    | { op: "start"; request: RequestInput<"task.start">; bg: boolean }
    | { op: "message"; request: RequestInput<"task.message">; fork: boolean; wait: boolean }
    | { op: "wait"; target: string; children: "any" | "all" | null; output: string | null }
    | { op: "get" | "cancel"; target: string }
    | { op: "list" }
  );
export type Result = { ok: boolean; reason: string; tasks: tasks.Task[]; exit_code: number; note?: tasks.Note };
export function handles(words: string[]): boolean {
  if (["run", "wait", "task"].includes(words[0])) return true;
  if (words[0] !== "message") return false;
  const args = new Args(words.slice(1));
  return (
    args.options.has("fork") ||
    args.options.has("busy") ||
    args.options.has("wait") ||
    args.options.has("workspace") ||
    (!conversationTarget(args.positional[0] ?? "") &&
      !/^(current|[1-9][0-9]*|(?:pane|headless):[1-9][0-9]*)$/.test(args.positional[0] ?? ""))
  );
}
function number(value: string | null, fallback = 0): number {
  if (value === null) return fallback;
  if (!/^[1-9][0-9]*$/.test(value) || !Number.isSafeInteger(Number(value)) || Number(value) > 0xffffffff)
    throw Error("Usage");
  return Number(value);
}
export async function parse(words: string[], caller = 0, input = () => Bun.stdin.text()): Promise<Invocation> {
  const group = words[0],
    end = words.indexOf("--"),
    split = group === "run" && end >= 0 ? end : words.length,
    args = new Args(words.slice(group === "task" ? 2 : 1, split)),
    timeout = Number(args.option("timeout") ?? 180),
    common: Common = { json: args.flag("json"), timeout, workspace: number(args.option("workspace")), caller };
  if (!Number.isFinite(timeout) || timeout < 0 || timeout > 2_147_483) throw Error("Usage");
  let result: Invocation;
  switch (group) {
    case "run": {
      const agent = args.option("agent") ?? "",
        stdin = args.flag("stdin"),
        request: RequestInput<"task.start"> = {
          workspace: common.workspace,
          group: args.option("group") ?? "",
          caller,
          agent,
          name: args.option("name") ?? "",
          cwd: args.option("cwd") ?? "",
          parent: number(args.option("parent")) || null,
          no_parent: args.flag("no-parent"),
          notify: !args.flag("no-notify"),
          hidden: args.flag("hidden"),
          argv: end < 0 ? [] : words.slice(end + 1),
          prompt: agent ? (stdin ? await input() : args.positional.join(" ")) : "",
        };
      if (agent) args.positional = [];
      if ((!agent && (!request.argv?.length || stdin)) || (agent && (!request.prompt?.trim() || request.argv?.length)))
        throw Error("Usage");
      result = { ...common, op: "start", request, bg: args.flag("bg") };
      break;
    }
    case "message": {
      const target = args.next(),
        stdin = args.flag("stdin"),
        text = stdin ? await input() : args.positional.join(" "),
        busy = args.option("busy") ?? "reject";
      if (!["reject", "queue", "steer"].includes(busy) || !text.trim()) throw Error("Usage");
      args.positional = [];
      result = {
        ...common,
        op: "message",
        request: { target, text, busy: busy as tasks.Busy, caller, workspace: common.workspace },
        fork: args.flag("fork"),
        wait: args.flag("wait"),
      };
      break;
    }
    case "wait": {
      const children = args.option("children"),
        output = args.option("output"),
        target = args.positional.shift() ?? "";
      if (children !== null && children !== "any" && children !== "all") throw Error("Usage");
      if ((!target && !children) || (children && (target || output !== null || !caller)) || output === "")
        throw Error("Usage");
      result = { ...common, op: "wait", children, output, target };
      break;
    }
    case "task": {
      const op = words[1];
      if (op === "list") result = { ...common, op };
      else if (op === "get" || op === "cancel") result = { ...common, op, target: args.next() };
      else throw Error("Usage");
      break;
    }
    default:
      throw Error("Usage");
  }
  args.end();
  return result;
}
function status(items: tasks.Task[], reason: string): Result {
  const task = items[0],
    exit =
      reason === "timeout"
        ? 124
        : reason === "output"
          ? 0
          : items.length === 1 && task.kind === "command" && task.exit_code !== null
            ? task.exit_code
            : items.every(t => t.state === "completed")
              ? 0
              : 1;
  return { ok: exit === 0, reason, tasks: items, exit_code: exit };
}
/** Chooses tasks once; subsequent work cannot extend an all-children wait. */
export class Waiter {
  private ids: Set<bigint> | null = null;
  private parent: tasks.Identity | null | undefined;
  private offsets = new Map<bigint, bigint>();
  private match = "";
  latest: tasks.Task[] = [];
  constructor(
    readonly children: "any" | "all" | null,
    readonly output: string | null,
    readonly stream: ((text: string) => void) | null = null,
    initial: tasks.Task | null = null,
  ) {
    if (initial) this.latest = [initial];
  }
  target(fallback: string): string {
    return !this.children && this.ids?.size === 1 ? `task:${[...this.ids][0]}` : fallback;
  }
  update(snapshot: tasks.Snapshot): Result | null {
    if (this.children) {
      if (this.parent === undefined) this.parent = snapshot.caller;
      if (!this.parent) throw Error("NoAgent");
      if (!tasks.same(this.parent, snapshot.caller)) throw Error("ParentChanged");
    }
    if (this.children === "any") {
      this.latest = snapshot.tasks.filter(t => tasks.same(t.parent, snapshot.caller));
      const note = snapshot.notes.find(n => !n.seen);
      if (!note) return this.latest.some(t => !tasks.stopped(t.state)) ? null : status([], "children");
      const task = snapshot.tasks.find(t => t.id === note.task);
      if (!task) return null;
      const result = status([task], note.state);
      if (note.state !== "completed") {
        result.ok = false;
        result.exit_code = task.exit_code || 1;
      }
      return { ...result, note };
    }
    if (this.ids === null) {
      let selected = snapshot.tasks;
      if (this.children === "all") {
        const own = selected.filter(t => tasks.same(t.parent, snapshot.caller));
        selected = own.filter(
          t => !tasks.settled(t.state) || !own.some(other => other.pane === t.pane && other.id > t.id),
        );
      }
      this.ids = new Set(selected.map(t => t.id));
      if (!this.children && !selected.length) throw Error("NoTask");
    }
    this.latest = snapshot.tasks.filter(t => this.ids!.has(t.id));
    if (this.latest.length !== this.ids.size) throw Error("TaskExpired");
    for (const task of this.latest) {
      if (this.output !== null && task.kind !== "command") throw Error("OutputWaitRequiresCommand");
      const previous = this.offsets.get(task.id);
      let offset = previous ?? (this.output !== null ? task.output_end : 0n);
      if (this.output !== null && offset < task.output_start)
        return { ok: false, reason: "output_truncated", tasks: [task], exit_code: 1 };
      if (offset < task.output_start) offset = task.output_start;
      const chunk = Buffer.from(task.output)
        .subarray(Number(offset - task.output_start))
        .toString();
      this.offsets.set(task.id, task.output_end);
      if (this.stream && task.kind === "command") this.stream(chunk);
      if (this.output !== null) {
        const text = this.match + chunk;
        if (text.includes(this.output)) return status([task], "output");
        this.match = this.output.length > 1 ? text.slice(-(this.output.length - 1)) : "";
      }
    }
    if (!this.latest.every(t => tasks.stopped(t.state))) return null;
    if (this.output !== null)
      return { ok: false, reason: "output_not_found", tasks: this.latest, exit_code: this.latest[0].exit_code || 1 };
    return status(this.latest, this.children ? "children" : this.latest[0].reason || this.latest[0].state);
  }
  timeout(): Result {
    return status(this.latest, "timeout");
  }
}
async function subscribe(
  connection: rpc.Connection,
  waiter: Waiter,
  query: RequestInput<"task.subscribe">,
): Promise<Result> {
  const { promise, resolve, reject } = Promise.withResolvers<Result>();
  let active = true;
  let initial = true;
  let pushed: Parameters<typeof tasks.decode>[0] | null = null;
  const update = (snapshot: Parameters<typeof tasks.decode>[0]) => {
    if (!active) return;
    try {
      const result = waiter.update(tasks.decode(snapshot));
      if (result) {
        active = false;
        resolve(result);
      }
    } catch (error) {
      active = false;
      reject(error);
    }
  };
  const offClose = connection.onClose(() => reject(connection.failure ?? Error("ConnectionClosed")));
  const offEvent = connection.onEvent(event => {
    if (event.type !== "tasks") return;
    if (initial) pushed = event;
    else update(event);
  });
  void connection.call("task.subscribe", query).then(reply => {
    update(reply.snapshot);
    initial = false;
    if (pushed) update(pushed);
  }, reject);
  try {
    return await promise;
  } finally {
    active = false;
    offEvent();
    offClose();
  }
}

function lines(result: Result, jsonOutput: boolean, stream: boolean): [stdout: string, stderr: string] {
  if (jsonOutput) return [json.stringify(result) + "\n", ""];
  return [
    !stream && result.tasks.length === 1 ? result.tasks[0].output : "",
    `${result.reason}${result.tasks.length ? ": " + result.tasks.map(label).join("; ") : ""}\n`,
  ];
}
function write(file: NodeJS.WriteStream, text: string): Promise<void> {
  if (!text) return Promise.resolve();
  return new Promise((resolve, reject) => file.write(text, error => (error ? reject(error) : resolve())));
}

async function wait(daemon: Daemon, inv: Invocation): Promise<void> {
  const children = inv.op === "wait" ? inv.children : null,
    output = inv.op === "wait" ? inv.output : null,
    stream = inv.op === "start" && !inv.request.agent && !inv.json,
    waiter = new Waiter(children, output, stream ? text => process.stdout.write(text) : null),
    token = children ? "" : `${process.pid}:${crypto.randomUUID()}`,
    stoppedWaiting = Promise.withResolvers<void>();
  let connection: rpc.Connection | null = null,
    timer: ReturnType<typeof setTimeout> | undefined,
    stopped: "timeout" | "interrupted" | null = null,
    target = inv.op === "wait" ? inv.target : "",
    submit =
      inv.op === "start"
        ? (conn: rpc.Connection) => conn.call("task.start", { ...inv.request, wait: token })
        : inv.op === "message"
          ? (conn: rpc.Connection) =>
              conn.call(inv.fork ? "task.fork" : "task.message", { ...inv.request, wait: token })
          : null;
  const stop = (reason: typeof stopped) => {
    if (stopped) return;
    stopped = reason;
    stoppedWaiting.resolve();
    connection?.close();
  };
  const interrupt = () => stop("interrupted");
  const startDeadline = () => {
    timer = setTimeout(() => stop("timeout"), inv.timeout * 1000);
  };
  process.on("SIGINT", interrupt);
  try {
    if (!submit) startDeadline();
    while (!stopped) {
      connection = new rpc.Connection(daemon.socket, { timeout_ms: 45_000 });
      try {
        await connection.call("hello");
        if (submit) {
          const send = submit;
          submit = null;
          const reply = await send(connection).finally(startDeadline);
          const task = tasks.decodeTask(reply.task);
          waiter.latest = [task];
          target = `task:${task.id}`;
          if (!inv.json) process.stderr.write(label(task) + "\n");
        }
        const result = await subscribe(connection, waiter, {
          target: waiter.target(target),
          caller: inv.caller,
          workspace: inv.workspace,
          wait: token,
        });
        if (children) {
          for (const [i, task] of result.tasks.entries()) {
            const reply = await connection.call("task.get", { target: `task:${task.id}` });
            result.tasks[i] = tasks.decodeTask(reply.task);
          }
        }
        if (stopped) break;
        const [stdout, stderr] = lines(result, inv.json, stream);
        const written = Promise.all([write(process.stdout, stdout), write(process.stderr, stderr)]);
        await Promise.race([written, stoppedWaiting.promise]);
        if (result.note && !stopped) {
          // A lost acknowledgment leaves already printed news available for recollection.
          try {
            await connection.call("task.ack", { caller: inv.caller, through: result.note.seq });
          } catch (error) {
            if (!connection.disconnected) throw error;
          }
        }
        process.exitCode = stopped === "interrupted" ? 130 : result.exit_code;
        return;
      } catch (error) {
        if (stopped) break;
        if (
          submit ||
          !connection.disconnected ||
          ![
            "ConnectionClosed",
            "ConnectFailed",
            "WebSocketFailed",
            "WebSocketConnectFailed",
            "ServerReloading",
            "ServerRolledBack",
            "ENOENT",
            "ECONNREFUSED",
            "ECONNRESET",
            "EPIPE",
          ].includes(errors.name(error) ?? "")
        )
          throw error;
      } finally {
        connection.close();
        connection = null;
      }
      if (!stopped) await Bun.sleep(50);
    }
    const result = waiter.timeout();
    if (stopped === "interrupted") Object.assign(result, { reason: stopped, exit_code: 130 });
    const [stdout, stderr] = lines(result, inv.json, stream);
    if (stdout) process.stdout.write(stdout);
    if (stderr) process.stderr.write(stderr);
    process.exitCode = result.exit_code;
  } finally {
    clearTimeout(timer);
    process.off("SIGINT", interrupt);
  }
}
function label(task: tasks.Task): string {
  return `task:${task.id} ${task.name || `pane:${task.pane}`} ${task.state}${task.exit_code !== null ? ` exit=${task.exit_code}` : ""}${task.reason ? ` ${task.reason}` : ""}${task.truncated ? " output_truncated" : ""}`;
}
export function list(items: tasks.Task[]): string {
  return items.length
    ? items.map(task => `${label(task)} workspace:${task.workspace}`).join("\n") + "\n"
    : "no tasks\n";
}
export async function run(daemon: Daemon, words: string[]): Promise<void> {
  const inv = await parse(words, Number(process.env.CORGI_PANE) || 0);
  const targeted =
    inv.op === "message" || inv.op === "get" || inv.op === "cancel" || (inv.op === "wait" && !inv.children);
  if (targeted) {
    const target = inv.op === "message" ? inv.request.target! : "target" in inv ? inv.target : "";
    const address = inv.op === "message" && inv.fork ? conversationTarget(target)?.conversation : null;
    if (inv.op === "message" && address) {
      const source = await openConversation(
        daemon,
        { ...address, workspace: inv.workspace || null, viewer: null },
        null,
        true,
      );
      if (!source.workspace || (inv.workspace && source.workspace !== inv.workspace)) throw Error("NoSession");
      inv.workspace = inv.request.workspace = source.workspace;
      inv.request.target = `${address.provider}:${address.session}`;
    } else if (target !== "parent" && !/^task:[1-9][0-9]*$/.test(target)) {
      const catalog = await cli_session.load(daemon);
      let session: cli_session.Session | null = null;
      try {
        session = catalog.resolve(target, inv);
      } catch (error) {
        if (!errors.is(error, "NoSession") || inv.op === "message") throw error;
        const scope = catalog.scope(inv),
          pane = /^(?:pane:)?([1-9][0-9]*)$/.exec(target),
          matching = catalog.tasks.tasks.filter(
            t => (pane ? t.pane === Number(pane[1]) : t.name === target) && (!scope || t.workspace === scope),
          );
        if (new Set(matching.map(t => t.workspace)).size > 1) throw Error("AmbiguousTarget");
        const task = matching.at(-1);
        if (!task) throw Error("NoTask");
        if ("target" in inv) inv.target = `task:${task.id}`;
        inv.workspace = task.workspace;
      }
      if (session) {
        inv.workspace = session.workspace;
        if (session.pane === null) {
          if (inv.op !== "message" || inv.fork || new Args(words.slice(1)).options.has("busy") || inv.wait)
            throw Error("PaneRequired");
          const destination = agentOrder.parse(session.target)!;
          const reply = await daemon.call("session.command", {
            command: { "agent.message": { target: destination, text: inv.request.text } },
          });
          process.stdout.write(inv.json ? json.stringify(reply) + "\n" : messaged(reply, destination));
          return;
        }
        if (inv.op === "message") {
          const helper = catalog.tasks.helpers.find(
            h => h.pane === session.pane && h.workspace === session.workspace && h.name === target,
          );
          inv.request.target = helper ? target : session.target;
          inv.request.workspace = session.workspace;
        } else if ("target" in inv) inv.target = session.target;
      }
    }
  }
  const query = { caller: inv.caller, workspace: inv.workspace };
  if (inv.op === "get" || inv.op === "cancel") {
    const reply = await daemon.call(inv.op === "get" ? "task.get" : "task.cancel", { ...query, target: inv.target }),
      task = tasks.decodeTask(reply.task);
    process.stdout.write(inv.json ? json.stringify(reply) + "\n" : label(task) + "\n" + task.output);
    return;
  }
  if (inv.op === "list") {
    const reply = await daemon.call("task.list", query);
    process.stdout.write(inv.json ? json.stringify(reply) + "\n" : list(tasks.decode(reply.snapshot).tasks));
    return;
  }
  if ((inv.op === "start" && inv.bg) || (inv.op === "message" && !inv.wait)) {
    const reply =
        inv.op === "start"
          ? await daemon.call("task.start", inv.request)
          : await daemon.call(inv.fork ? "task.fork" : "task.message", inv.request),
      task = tasks.decodeTask(reply.task);
    process.stdout.write(inv.json ? json.stringify({ ok: true, task }) + "\n" : label(task) + "\n");
    return;
  }
  await wait(daemon, inv);
}
