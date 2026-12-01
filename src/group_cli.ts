import { Args, agentTarget, id } from "./cli";
import type * as rpc from "./rpc_http";
import type { CommandInput } from "./protocol";
import { stringify } from "./json";

export function parse(words: string[], caller = 0) {
  const args = new Args(words.slice(2)),
    json = args.flag("json"),
    workspace = args.options.has("workspace") ? id(args.required("workspace")) : 0,
    action = words[1];
  let command: CommandInput | null = null;
  switch (action) {
    case "list":
      break;
    case "create":
      command = { "group.create": { workspace, name: args.next() } };
      break;
    case "add":
      command = { "group.add": { workspace, group: id(args.next()), target: agentTarget(args.next(), caller) } };
      break;
    case "remove":
      command = { "group.remove": { workspace, target: agentTarget(args.next(), caller) } };
      break;
    case "rename":
      command = { "group.rename": { workspace, group: id(args.next()), name: args.next() } };
      break;
    case "move": {
      const group = id(args.next()),
        before = args.options.has("before") ? agentTarget(args.required("before"), caller) : null,
        before_group = args.options.has("before-group") ? id(args.required("before-group")) : null;
      if (before && before_group) throw Error("Usage");
      command = { "group.move": { workspace, group, before, before_group } };
      break;
    }
    case "fold":
    case "unfold":
      command = { "group.fold": { workspace, group: id(args.next()), folded: action === "fold" } };
      break;
    case "ungroup":
      command = { "group.ungroup": { workspace, group: id(args.next()) } };
      break;
    default:
      throw Error("Usage");
  }
  args.end();
  if (!workspace && !caller) throw Error("MissingWorkspace");
  return { action, workspace, command, json };
}
export async function run(daemon: Pick<rpc.Client, "call">, words: string[], caller: number): Promise<void> {
  const inv = parse(words, caller);
  if (!inv.workspace) inv.workspace = (await daemon.call("session.locate", { pane: caller })).result.workspace;
  if (inv.command) {
    Object.values(inv.command)[0].workspace = inv.workspace;
    const reply = await daemon.call("session.command", { command: inv.command });
    process.stdout.write(
      inv.json ? stringify(reply) + "\n" : inv.action === "create" ? `group ${reply.result.group}\n` : "ok\n",
    );
    return;
  }
  const snapshot = await daemon.call("session.list"),
    ws = snapshot.result.workspaces.find((ws: { id: number }) => ws.id === inv.workspace);
  if (!ws) throw Error("NoWorkspace");
  const groups = ws.agent_groups ?? [];
  process.stdout.write(
    inv.json
      ? stringify({ workspace: inv.workspace, groups }) + "\n"
      : groups
          .map(
            (g: { id: number; name: string; folded: boolean; members: unknown[] }) =>
              `${g.id}\t${g.name}\t${g.members.length} members${g.folded ? " (folded)" : ""}\n`,
          )
          .join("") || "no groups\n",
  );
}
