import * as protocol from "./protocol";
import { test, expect, spyOn } from "bun:test";
import { Runtime } from "./runtime";
import { Workspace } from "./workspace";
import { execute, location, snapshot, viewerSnapshot } from "./session";
import { stringify } from "./json";
import { byProvider, Text } from "./providers";
import * as worktrees from "./worktrees";
import { parseInventory } from "./trackers/worktrees";
import { Path } from "./bounded_text";
import { addPane } from "./fixtures/runtime";
import { FakeClient } from "./fixtures/headless_client";
import { Session } from "./headless";
const ctx = { socket: "/tmp/corgi-test", executable: "/bin/corgi", theme: {} };
function setup() {
  const r = new Runtime(),
    home = new Workspace(1, "/tmp"),
    away = new Workspace(2, "/tmp");
  r.workspaces.items = [home, away];
  return { r, home, away };
}
const topology = (r: Runtime) => stringify(r.workspaces.items.map(w => w.model));
const moveGroup = (r: Runtime, command: protocol.CommandInput) => execute(r, ctx, protocol.decodeCommand(command));
test("headless chats archive without stopping the provider client", async () => {
  const { r, home } = setup(),
    client = new FakeClient(),
    session = new Session(10, "codex", "/tmp", client);
  session.workspace_id = home.id;
  session.apply(r.conversations, { kind: "conversation", session: "thread", parent: null, role: null, shown: true });
  r.sessions.push(session);
  try {
    await execute(
      r,
      ctx,
      protocol.decodeCommand({
        "chat.archive": { workspace: home.id, target: { headless: 10 }, provider: "codex", session: "thread" },
      }),
    );
    expect(home.archived_chats.has({ provider: "codex", session: "thread" })).toBe(true);
    expect(client.closed).toBe(false);
    expect(r.sessions).toContain(session);
  } finally {
    r.destroy();
  }
});

test("a failed closed-chat restore retains the archive", async () => {
  const { r, home } = setup();
  home.archived_chats.add({
    provider: "codex",
    session: "closed",
    name: "Saved",
    cwd: "/tmp",
    account: "",
    archived_at: 100,
    last_message_at: 50,
  });
  const resume = spyOn(r, "resumeAgent").mockRejectedValue(new Error("ResumeFailed"));
  try {
    await expect(
      execute(
        r,
        ctx,
        protocol.decodeCommand({ "chat.restore": { workspace: home.id, provider: "codex", session: "closed" } }),
      ),
    ).rejects.toThrow("ResumeFailed");
    expect(home.archived_chats.items).toHaveLength(1);
    expect(r.panes).toHaveLength(0);
  } finally {
    resume.mockRestore();
    r.destroy();
  }
});
test("chat archives preserve terminals and groups, reject stale identities, and restore independently", async () => {
  const { r, home, away } = setup();
  try {
    const p = addPane(r, home),
      other = addPane(r, home),
      agent = p.agent();
    agent.provider = "claude";
    agent.session = new Text("saved-chat");
    p.label = "Feature";
    const group = home.agent_groups.join({ pane: other.id }, { pane: p.id });
    const layout = topology(r),
      members = structuredClone(group.members);
    const command = {
      "chat.archive": { workspace: home.id, target: { pane: p.id }, provider: "claude", session: "saved-chat" },
    };
    await execute(r, ctx, protocol.decodeCommand(command));
    expect(topology(r)).toBe(layout);
    expect(r.panes).toHaveLength(2);
    expect(group.members).toEqual(members);
    expect(home.archived_chats.items[0]).toMatchObject({ provider: "claude", session: "saved-chat", name: "Feature" });
    expect(snapshot(r).workspaces[0].archived_chats).toHaveLength(1);
    await expect(
      execute(r, ctx, protocol.decodeCommand({ "chat.archive": { ...command["chat.archive"], workspace: away.id } })),
    ).rejects.toThrow("InvalidDestination");
    agent.session = new Text("new-chat");
    await expect(execute(r, ctx, protocol.decodeCommand(command))).rejects.toThrow("ConversationChanged");
    expect(home.archived_chats.items).toHaveLength(1);
    agent.session = new Text("saved-chat");
    await execute(
      r,
      ctx,
      protocol.decodeCommand({ "chat.restore": { workspace: home.id, provider: "claude", session: "saved-chat" } }),
    );
    expect(home.archived_chats.items).toHaveLength(0);
    expect(topology(r)).toBe(layout);
  } finally {
    r.destroy();
  }
});

test("restoring a closed archived chat creates a sleeping pane before removing its archive entry", async () => {
  const { r, home } = setup();
  try {
    home.archived_chats.add({
      provider: "codex",
      session: "closed",
      name: "Saved",
      cwd: "/tmp",
      account: "",
      archived_at: 100,
      last_message_at: 50,
    });
    const result = await execute(
      r,
      ctx,
      protocol.decodeCommand({ "chat.restore": { workspace: home.id, provider: "codex", session: "closed" } }),
    );
    const pane = r.pane(result.pane!)!;
    expect(pane.dormant).toBe(true);
    expect(pane.resume_hint.session.text()).toBe("closed");
    expect(home.archived_chats.items).toEqual([]);
  } finally {
    r.destroy();
  }
});
test("moving a subgroup keeps its members, fold state and internal order together", async () => {
  const { r, home, away } = setup();
  try {
    const [a, b, c, d] = Array.from({ length: 4 }, () => addPane(r, home).id),
      outside = addPane(r, away).id,
      group = home.agent_groups.join({ pane: b }, { pane: a });
    group.folded = true;
    snapshot(r);
    await moveGroup(r, { "group.move": { workspace: home.id, group: group.id, before: { pane: d } } });
    expect(home.agent_order.items).toEqual([c, a, b, d].map(pane => ({ pane })));
    expect(group.members).toEqual([{ pane: a }, { pane: b }]);
    expect(group.folded).toBe(true);
    await moveGroup(r, { "group.move": { workspace: home.id, group: group.id } });
    expect(home.agent_order.items).toEqual([c, d, a, b].map(pane => ({ pane })));
    const before = topology(r);
    await expect(
      moveGroup(r, { "group.move": { workspace: home.id, group: group.id, before: { pane: outside } } }),
    ).rejects.toThrow("InvalidDestination");
    expect(topology(r)).toBe(before);
    home.activity_order.items = [c, d, a, b].map(pane => ({ pane }));
    await moveGroup(r, {
      "group.move": { workspace: home.id, group: group.id, before: { pane: c }, mode: "place" },
    });
    expect(home.activity_order.items).toEqual([a, b, c, d].map(pane => ({ pane })));
  } finally {
    r.destroy();
  }
});

test("subgroups move before folded groups and empty groups retain a destination", async () => {
  const { r, home } = setup();
  try {
    const [a, b, c] = Array.from({ length: 3 }, () => addPane(r, home).id),
      first = home.agent_groups.join({ pane: b }, { pane: a }),
      second = home.agent_groups.create("Second"),
      empty = home.agent_groups.create("Empty");
    home.agent_groups.add(second.id, { pane: c });
    second.folded = true;
    snapshot(r);
    await moveGroup(r, { "group.move": { workspace: home.id, group: second.id, before_group: first.id } });
    expect(home.agent_order.items).toEqual([c, a, b].map(pane => ({ pane })));
    await moveGroup(r, { "group.move": { workspace: home.id, group: empty.id, before: { pane: a } } });
    expect(empty.before).toEqual({ pane: a });
    await moveGroup(r, { "group.move": { workspace: home.id, group: empty.id } });
    expect(empty.before).toBeNull();
    await moveGroup(r, { "group.move": { workspace: home.id, group: empty.id, before: { pane: a } } });
    await moveGroup(r, { "group.move": { workspace: home.id, group: second.id, before: { pane: a } } });
    expect(empty.before).toEqual({ pane: c });
    await moveGroup(r, { "group.move": { workspace: home.id, group: second.id, before_group: empty.id } });
    expect(empty.before).toEqual({ pane: a });
  } finally {
    r.destroy();
  }
});

test("sidebar and tab moves share an order, with the latest move winning", async () => {
  const { r, home, away } = setup();
  try {
    const [a, b, c] = [addPane(r, home).id, addPane(r, home).id, addPane(r, home).id],
      outside = addPane(r, away).id,
      order = () => snapshot(r).workspaces[0].agent_order,
      targets = (...ids: number[]) => ids.map(pane => ({ pane }));
    for (const id of [a, b, c]) r.pane(id)!.agent().provider = "claude";
    // Legacy independent sidebar ordering yields to the current numbered tabs.
    home.agent_order.items = targets(c, b, a);
    expect(order()).toEqual(targets(a, b, c));
    const revision = home.model.revision;
    await execute(r, ctx, { "agent.move": { workspace: home.id, target: { pane: c }, before: { pane: a } } });
    expect(home.model.tabs.map(t => home.model.firstPane(t.root))).toEqual([c, a, b]);
    expect(home.model.revision).toBeGreaterThan(revision);
    expect(order()).toEqual(targets(c, a, b));
    await execute(r, ctx, { "tab.move": { target: location(r, b).tab, destination: { before: location(r, c).tab } } });
    expect(order()).toEqual(targets(b, c, a));
    await execute(r, ctx, { "agent.move": { workspace: home.id, target: { pane: b }, before: null } });
    expect(order()).toEqual(targets(c, a, b));
    r.pane(a)!.agent().state = "working";
    r.pane(c)!.agent().state = "blocked";
    expect(order()).toEqual(targets(c, a, b));
    expect(away.model.firstPane(away.model.tabs[0].root)).toBe(outside);
    const before = topology(r);
    await expect(
      execute(r, ctx, { "agent.move": { workspace: home.id, target: { pane: a }, before: { pane: outside } } }),
    ).rejects.toThrow("InvalidDestination");
    expect(topology(r)).toBe(before);
    expect(order()).toEqual(targets(c, a, b));
  } finally {
    r.destroy();
  }
});
test("sidebar moves keep split tabs together and workspace moves refresh both orders", async () => {
  const { r, home, away } = setup();
  try {
    const a = addPane(r, home).id,
      b = addPane(r, home).id,
      split = addPane(r, home, a).id,
      outside = addPane(r, away).id;
    snapshot(r);
    const layout = stringify(home.model.nodes);
    await execute(r, ctx, { "agent.move": { workspace: home.id, target: { pane: split }, before: { pane: a } } });
    expect(snapshot(r).workspaces[0].agent_order).toEqual([{ pane: split }, { pane: a }, { pane: b }]);
    expect(stringify(home.model.nodes)).toBe(layout);
    await execute(r, ctx, { "agent.move": { workspace: home.id, target: { pane: split }, before: null } });
    expect(home.agent_order.slice()).toEqual([{ pane: b }, { pane: a }, { pane: split }]);
    expect(home.model.count).toBe(2);
    expect(home.model.tabForPane(a)).toBe(home.model.tabForPane(split));
    await execute(r, ctx, {
      "tab.move": { target: location(r, a).tab, destination: { before: location(r, outside).tab } },
    });
    expect(home.agent_order.slice()).toEqual([{ pane: b }]);
    expect(away.agent_order.slice()).toEqual([{ pane: a }, { pane: split }, { pane: outside }]);
  } finally {
    r.destroy();
  }
});

test("delayed bulk actions cannot star, unstar or close a replacement conversation", async () => {
  const { r, home } = setup();
  try {
    const pane = addPane(r, home),
      target = { pane: pane.id },
      first = r.conversations.get("codex", "first"),
      next = r.conversations.get("codex", "next");
    pane.attachment.select(first);
    const expected = {
      provider: first.provider(),
      session: first.state.sessionId(),
      conversation: first.id,
      binding: pane.attachment.generation,
    };
    const pin = (pinned: boolean) =>
      execute(r, ctx, { "agent.pin": { workspace: home.id, target, pinned, before: null, expected } });
    const close = () => execute(r, ctx, { "pane.close": { target: pane.id, expected } });
    pane.attachment.select(next);
    await expect(pin(true)).rejects.toThrow("StaleAgent");
    expect(home.pinned_agents.has(target)).toBe(false);
    r.starAgent(home, target, true);
    await expect(pin(false)).rejects.toThrow("StaleAgent");
    expect(home.pinned_agents.has(target)).toBe(true);
    await expect(close()).rejects.toThrow("StaleAgent");
    expect(r.pane(pane.id)?.attachment.actor).toBe(next);
    // Even returning to the same session has a new binding.
    pane.attachment.select(first);
    await expect(close()).rejects.toThrow("StaleAgent");
    expect(r.pane(pane.id)?.attachment.actor).toBe(first);
  } finally {
    r.destroy();
  }
});

test("a headless star checks the selected session and conversation before changing pins", async () => {
  const { r, home } = setup();
  try {
    const session = new Session(1, "claude", "/tmp", new FakeClient());
    session.workspace_id = home.id;
    session.session = "first";
    const actor = r.conversations.get(session.provider, session.session);
    session.attachment.select(actor);
    r.sessions.push(session);
    const target = { headless: session.id },
      expected = { provider: session.provider, session: session.session, conversation: actor.id, binding: null };
    const pin = () =>
      execute(r, ctx, protocol.decodeCommand({ "agent.pin": { workspace: home.id, target, expected } }));
    session.session = "next";
    await expect(pin()).rejects.toThrow("StaleAgent");
    session.session = "first";
    session.attachment.select(r.conversations.get(session.provider, "other"));
    await expect(pin()).rejects.toThrow("StaleAgent");
    expect(home.pinned_agents.has(target)).toBe(false);
    session.attachment.select(actor);
    await pin();
    expect(home.pinned_agents.has(target)).toBe(true);
  } finally {
    r.destroy();
  }
});
test("moving launcher rows atomically persists order and visibility only in the selected workspace", async () => {
  const { r, home, away } = setup();
  try {
    const command = {
      workspace: home.id,
      row: "codex",
      before: "claude",
      order: ["claude", "codex", "profile:copy"],
      shown: false,
    };
    await execute(r, ctx, protocol.decodeCommand({ "agent.launcher.move": command }));
    expect(home.launcher_order).toEqual(["codex", "claude", "profile:copy"]);
    expect(home.launcher_hidden).toEqual(["codex"]);
    expect(r.launcher_added).toEqual([]);
    expect(away.launcher_order).toEqual([]);
    await execute(r, ctx, protocol.decodeCommand({ "agent.launcher.move": { ...command, before: null, shown: true } }));
    expect(home.launcher_order).toEqual(["claude", "profile:copy", "codex"]);
    expect(home.launcher_hidden).toEqual([]);
    expect(r.launcher_added).toEqual(["codex"]);
    await expect(
      execute(r, ctx, protocol.decodeCommand({ "agent.launcher.move": { ...command, row: "bogus" } })),
    ).rejects.toThrow("InvalidRow");
    expect(home.launcher_order).toEqual(["claude", "profile:copy", "codex"]);
  } finally {
    r.destroy();
  }
});
test("pane keys and send follow the destination's current keyboard modes", async () => {
  const { r, home } = setup();
  const id = addPane(r, home).id,
    terminal = r.pane(id)!.terminal,
    pending = () => terminal.native({ op: "takePending" });
  try {
    for (const [mode, expected, enter] of [
      ["", "\x1b[A\x1b[1;5D\r\x1b", "\r"],
      ["\x1b[?1h", "\x1bOA\x1b[1;5D\r\x1b", "\r"],
      ["\x1b[>9u", "\x1b[A\x1b[1;5D\x1b[13u\x1b[27u", "\x1b[13u"],
      ["\x1b[<u\x1b[?1l", "\x1b[A\x1b[1;5D\r\x1b", "\r"],
    ]) {
      terminal.feed(mode);
      await execute(r, ctx, { "pane.keys": { target: id, text: "up ctrl+left enter esc" } });
      expect(pending()).toBe(expected);
      await execute(r, ctx, { "pane.send": { target: id, text: "hello", enter: true } });
      expect(pending()).toBe("hello" + enter);
    }
    terminal.feed("\x1b[>9u\x1b[?2004h");
    await execute(r, ctx, { "pane.send": { target: id, text: "hello", enter: true } });
    expect(pending()).toBe("\x1b[200~hello\x1b[201~\x1b[13u");
    await expect(execute(r, ctx, { "pane.keys": { target: id, text: "enter invalid-key" } })).rejects.toThrow(
      "InvalidKey",
    );
    expect(pending()).toBe("");
  } finally {
    r.destroy();
  }
});
test("forking uses the conversation's listed worktree, preserving a folder within it", async () => {
  const { r, home } = setup();
  try {
    home.worktrees = {
      common_dir: "/tmp/.git",
      base: null,
      stale: false,
      agents: [],
      entries: parseInventory("worktree /tmp\0\0worktree /tmp/linked\0\0"),
    };
    const id = addPane(r, home).id,
      source = r.pane(id)!,
      actor = r.conversations.get("codex", "11111111-1111-4111-8111-111111111111");
    source.attachment.select(actor);
    source.cwd = "/tmp/shell";
    const directories: string[] = [];
    r.forkAgent = async (opts, target) => {
      directories.push(opts.cwd);
      return target;
    };
    const fork = () => execute(r, ctx, { "agent.fork": { target: id, name: null, check: false } });
    worktrees.recordPlacement(actor.state, home.worktrees.common_dir, [
      { target: { pane: id }, path: "/tmp/linked", source: "write", stale: false },
    ]);
    actor.state.cwd = new Path("/tmp");
    await fork();
    actor.state.cwd = new Path("/tmp/linked/src");
    await fork();
    worktrees.recordPlacement(actor.state, home.worktrees.common_dir, []);
    actor.state.cwd = new Path("/tmp/agent");
    await fork();
    actor.state.cwd = new Path();
    await fork();
    expect(directories).toEqual(["/tmp/linked", "/tmp/linked/src", "/tmp/agent", "/tmp/shell"]);
  } finally {
    r.destroy();
  }
});
test("the first snapshot places a reopened conversation without waiting for discovery", async () => {
  const { r, home } = setup();
  try {
    home.worktrees = {
      common_dir: "/tmp/project/.git",
      base: null,
      stale: false,
      agents: [],
      entries: parseInventory(
        "worktree /tmp\0branch refs/heads/main\0\0worktree /tmp/linked\0branch refs/heads/feature\0\0",
      ),
    };
    const id = addPane(r, home).id,
      actor = r.conversations.get("codex", "known");
    r.pane(id)!.attachment.select(actor);
    r.pane(id)!.dormant = true;
    worktrees.recordPlacement(actor.state, home.worktrees.common_dir, [
      { target: { pane: id }, path: "/tmp/linked", source: "write", stale: false },
    ]);
    await execute(r, ctx, { "pane.close": { target: id, expected: null } });
    const reopened = await execute(r, ctx, {
      "agent.resume": {
        workspace: home.id,
        cwd: "/tmp",
        provider: "codex",
        session: "known",
        asleep: true,
        name: "",
        account: "",
      },
    });
    expect(reopened.pane).not.toBe(id);
    const associations = () => snapshot(r).workspaces[0].worktrees!.agents;
    expect(associations()).toEqual([
      { target: { pane: reopened.pane }, path: "/tmp/linked", source: "write", stale: false },
    ]);
    // The same binding path handles manually selected known and unseen sessions.
    const fresh = r.conversations.get("codex", "unseen");
    r.pane(reopened.pane!)!.attachment.select(fresh);
    expect(associations()).toEqual([]);
    r.pane(reopened.pane!)!.attachment.select(actor);
    expect(associations()[0].path).toBe("/tmp/linked");
    // Another provider with the same session text cannot inherit this placement.
    r.pane(reopened.pane!)!.attachment.select(r.conversations.get("claude", "known"));
    expect(associations()).toEqual([]);
    r.pane(reopened.pane!)!.attachment.select(actor);
    home.worktrees.entries = home.worktrees.entries.filter(e => e.primary);
    expect(associations()).toEqual([]);
  } finally {
    r.destroy();
  }
});
test("a workspace takes tabs past 24, from new tabs and moves alike", async () => {
  const { r, home, away } = setup();
  try {
    const one = addPane(r, home).id,
      split = addPane(r, home, one).id;
    for (let i = 1; i < 24; i++) addPane(r, home).id;
    addPane(r, away).id;
    const outside = location(r, addPane(r, away).id).tab;
    for (const cmd of [
      { "pane.move": { target: split, destination: { new_tab: "" } } },
      { "tab.move": { target: outside, destination: { workspace: home.id } } },
      { "tab.move": { target: outside, destination: { after: location(r, one).tab } } },
    ])
      await execute(r, ctx, cmd);
    expect(home.model.count).toBe(26);
    expect(home.model.tabs.findIndex(t => t.id === outside)).toBe(1);
    addPane(r, home).id;
    expect(home.model.count).toBe(27);
  } finally {
    r.destroy();
  }
});
test("a tab cannot merge into itself, and missing destinations change nothing", async () => {
  const { r, home } = setup();
  try {
    const one = addPane(r, home).id,
      split = addPane(r, home, one).id,
      two = addPane(r, home).id,
      tab = location(r, one).tab,
      before = topology(r);
    for (const [cmd, error] of [
      [{ "tab.merge": { target: tab, other: split, direction: "right" } }, "InvalidDestination"],
      [
        {
          "pane.move": {
            target: split,
            destination: { beside: { other: split, direction: "right" } },
          },
        },
        "InvalidDestination",
      ],
      [
        {
          "pane.move": {
            target: one,
            destination: { beside: { other: 99999 } },
          },
        },
        "NoPane",
      ],
      [{ "pane.move": { target: 99999, destination: { new_tab: "" } } }, "NoPane"],
      [{ "pane.swap": { target: one, other: 99999 } }, "NoPane"],
      [{ "tab.move": { target: tab, destination: { before: 99999 } } }, "NoTab"],
      [{ "tab.move": { target: tab, destination: { workspace: 99 } } }, "NoWorkspace"],
      [{ "pane.resize": { target: two, axis: "horizontal", ratio: 600 } }, "NoSplit"],
      [{ "pane.resize": { target: one, axis: "horizontal", ratio: 50 } }, "InvalidRatio"],
    ] as const)
      await expect(execute(r, ctx, protocol.decodeCommand(cmd))).rejects.toThrow(error);
    expect(topology(r)).toBe(before);
  } finally {
    r.destroy();
  }
});
test("merging a tab moves its whole tree beside a pane in any workspace", async () => {
  const { r, home, away } = setup();
  try {
    const left = addPane(r, home).id,
      right = addPane(r, home, left).id,
      target = addPane(r, home).id,
      kept = location(r, target).tab;
    const merged = await execute(r, ctx, {
      "tab.merge": {
        target: location(r, left).tab,
        other: target,
        direction: "right",
      },
    });
    expect(merged).toMatchObject({ pane: left, tab: kept, workspace: home.id });
    expect(home.model.count).toBe(1);
    const root = home.model.nodes[home.model.tabs[0].root]!;
    expect("split" in root).toBe(true);
    if ("split" in root) expect(home.model.firstPane(root.split.first)).toBe(target);
    const lone = addPane(r, away).id,
      rev = home.model.revision,
      otherRev = away.model.revision;
    const joined = await execute(r, ctx, {
      "tab.merge": {
        target: location(r, lone).tab,
        other: right,
        direction: "down",
      },
    });
    expect(joined).toMatchObject({ pane: lone, tab: kept, workspace: home.id });
    expect(away.model.count).toBe(0);
    expect(home.model.revision).toBe(rev + 1n);
    expect(away.model.revision).toBe(otherRev + 1n);
  } finally {
    r.destroy();
  }
});
test("swapping panes exchanges their places, across workspaces too", async () => {
  const { r, home, away } = setup();
  try {
    const left = addPane(r, home).id,
      right = addPane(r, home, left).id,
      other = addPane(r, away).id,
      tab = location(r, left).tab;
    await execute(r, ctx, { "pane.swap": { target: left, other: right } });
    const root = home.model.nodes[home.model.tabs[0].root]!;
    if ("split" in root) expect(home.model.firstPane(root.split.first)).toBe(right);
    const rev = home.model.revision,
      otherRev = away.model.revision;
    const swapped = await execute(r, ctx, {
      "pane.swap": { target: left, other },
    });
    expect(swapped.workspace).toBe(away.id);
    expect(location(r, other)).toMatchObject({
      pane: other,
      tab,
      workspace: home.id,
    });
    expect(home.model.revision).toBe(rev + 1n);
    expect(away.model.revision).toBe(otherRev + 1n);
  } finally {
    r.destroy();
  }
});
test("moving live panes into an archived workspace reveals it without waking its other panes", async () => {
  const { r, home, away } = setup();
  try {
    const live = addPane(r, home).id,
      sleeping = addPane(r, away).id;
    r.pane(sleeping)!.terminal.exited = true;
    r.archiveWorkspace(away.id);
    await execute(r, ctx, { "pane.swap": { target: sleeping, other: live } });
    expect(away.archived).toBe(false);
    expect(location(r, live).workspace).toBe(away.id);
    expect(r.pane(sleeping)!.dormant).toBe(true);
  } finally {
    r.destroy();
  }
});
test("an account's YOLO and Show are its own, apart from its provider's", async () => {
  const { r } = setup();
  try {
    const run = (cmd: protocol.CommandInput) => execute(r, ctx, protocol.decodeCommand(cmd));
    await run({ "agent.yolo": { provider: "claude", enabled: true, account: "/accounts/work" } });
    expect([r.yolo("claude", ""), r.yolo("claude", "/accounts/work"), r.yolo("codex", "")]).toEqual([
      false,
      true,
      false,
    ]);
    await run({ "agent.yolo": { provider: "claude", enabled: true } });
    await run({ "agent.yolo": { provider: "claude", enabled: false, account: "/accounts/work" } });
    expect([r.agent_yolo.claude, r.account_yolo]).toEqual([true, []]);
    await expect(run({ "agent.yolo": { provider: "claude", enabled: true, account: "work" } })).rejects.toThrow(
      "InvalidAccount",
    );
    await run({
      "agent.visibility": { hidden: { codex: true }, hidden_accounts: ["/accounts/work", "/accounts/work"] },
    });
    // A viewer that sends no accounts keeps the hidden ones, and one that leaves out a provider keeps it.
    await run({ "agent.visibility": { hidden: { claude: true } } });
    expect([r.agent_hidden, r.account_hidden]).toEqual([
      byProvider(p => p === "claude" || p === "codex"),
      ["/accounts/work"],
    ]);
    await expect(run({ "agent.visibility": { hidden: {}, hidden_accounts: ["work"] } })).rejects.toThrow(
      "InvalidAccount",
    );
    expect(snapshot(r)).toMatchObject({ account_yolo: [], account_hidden: ["/accounts/work"] });
    await run({ "agent.yolo": { provider: "pi", enabled: true } });
    await run({ "agent.yolo": { provider: "pi", enabled: true, account: "/accounts/pi" } });
    expect(r.yolo("pi", "")).toBe(false);
    expect(r.yolo("pi", "/accounts/pi")).toBe(false);
  } finally {
    r.destroy();
  }
});
test("a workspace hides launcher rows for itself, and a deleted command's slot comes back shown", async () => {
  const { r, home, away } = setup();
  try {
    const run = (cmd: protocol.CommandInput) => execute(r, ctx, protocol.decodeCommand(cmd));
    for (const row of ["claude", "claude:/accounts/work", "custom0", "custom0"])
      await run({ "agent.workspace_visibility": { workspace: home.id, row, shown: false } });
    await run({ "agent.workspace_visibility": { workspace: away.id, row: "custom0", shown: false } });
    await run({ "agent.workspace_visibility": { workspace: home.id, row: "claude", shown: true } });
    expect([home.launcher_hidden, away.launcher_hidden]).toEqual([["claude:/accounts/work", "custom0"], ["custom0"]]);
    for (const row of ["terminal", "claude:work", "custom9"])
      await expect(run({ "agent.workspace_visibility": { workspace: home.id, row, shown: false } })).rejects.toThrow(
        "InvalidRow",
      );
    expect(snapshot(r).workspaces[0].launcher_hidden).toEqual(["claude:/accounts/work", "custom0"]);
    await run({ "agent.command": { index: 0, command: "claude --model opus", resolve: false } });
    await run({ "agent.command": { index: 0, command: "", resolve: false } });
    expect([home.launcher_hidden, away.launcher_hidden]).toEqual([["claude:/accounts/work"], []]);
  } finally {
    r.destroy();
  }
});

test("explicit additions are independent of automatic visibility and removal clears them", async () => {
  const { r, home } = setup();
  try {
    const run = (cmd: protocol.CommandInput) => execute(r, ctx, protocol.decodeCommand(cmd));
    expect(r.launcher_added).toEqual([]);
    for (const row of ["pi", "omp", "pi", "claude:/accounts/work", "custom0"])
      await run({ "agent.workspace_visibility": { workspace: home.id, row, shown: true } });
    expect(snapshot(r).launcher_added).toEqual(["pi", "omp", "claude:/accounts/work"]);
    await run({ "agent.workspace_visibility": { workspace: home.id, row: "pi", shown: false } });
    expect(r.launcher_added).toContain("pi");
    await run({ "agent.visibility": { hidden: { pi: true }, hidden_accounts: ["/accounts/work"] } });
    expect(r.launcher_added).toEqual(["omp"]);
  } finally {
    r.destroy();
  }
});
test("a command saved without semantics keeps its own until its text changes", async () => {
  const { r } = setup();
  try {
    const run = (cmd: protocol.CommandInput) => execute(r, ctx, protocol.decodeCommand(cmd));
    const semantics = { provider: "pi" as const, suggested_name: "Saved" };
    await run({ "agent.command": { index: 0, command: "pi --model x", resolve: false, semantics } });
    // A viewer that can't read the provider toggles the command without them.
    await run({ "agent.command": { index: 0, command: "pi --model x", resolve: false, hidden: true } });
    expect([r.agent_commands[0].hidden, r.agent_commands[0].semantics]).toMatchObject([true, semantics]);
    await run({ "agent.command": { index: 0, command: "claude", resolve: false } });
    expect(r.agent_commands[0].semantics.provider).toBe("claude");
  } finally {
    r.destroy();
  }
});
test("a viewer's snapshot stays byte-stable while only output and stamps move", () => {
  const { r, home } = setup();
  try {
    const id = addPane(r, home).id,
      actor = r.conversations.get("codex", "stable");
    r.pane(id)!.attachment.select(actor);
    actor.observed_at = 10000001;
    actor.children_observed_at = actor.observed_at;
    const before = stringify(viewerSnapshot(r));
    r.wrote();
    Object.assign(r.resources.current, { cores: 8 });
    actor.observed_at += 1000000;
    actor.children_observed_at = actor.observed_at;
    expect(stringify(viewerSnapshot(r))).toBe(before);
    expect(snapshot(r).conversations[0].observed_at).toBe(actor.observed_at);
    actor.observed_at += 5000000;
    expect(stringify(viewerSnapshot(r))).not.toBe(before);
  } finally {
    r.destroy();
  }
});
test("a viewer's snapshot leaves out conversations nothing is attached to", () => {
  const { r, home } = setup();
  try {
    const attached = r.conversations.get("claude", "attached"),
      child = r.conversations.get("claude", "child");
    child.parent = attached.id;
    r.conversations.get("claude", "detached");
    r.pane(addPane(r, home).id)!.attachment.select(attached);
    const shown = viewerSnapshot(r).conversations;
    expect(shown.map(a => a.id)).toEqual([attached.id, child.id]);
    expect(shown[0].attachments).toBe(1);
    expect(snapshot(r).conversations.length).toBe(3);
  } finally {
    r.destroy();
  }
});

test("conversation groups share daemon state and reject cross-workspace members without changing layout", async () => {
  const { r, home, away } = setup();
  try {
    const a = addPane(r, home),
      b = addPane(r, home),
      outside = addPane(r, away),
      before = topology(r);
    const created = await execute(r, ctx, { "group.create": { workspace: home.id, name: "Research" } });
    expect(created.group).toBe(1);
    await execute(r, ctx, { "group.add": { workspace: home.id, group: 1, target: { pane: a.id } } });
    await execute(r, ctx, { "group.join": { workspace: home.id, target: { pane: b.id }, other: { pane: a.id } } });
    await execute(r, ctx, { "group.rename": { workspace: home.id, group: 1, name: "Build" } });
    await execute(r, ctx, { "group.fold": { workspace: home.id, group: 1, folded: true } });
    expect(snapshot(r).workspaces[0].agent_groups).toEqual([
      { id: 1, name: "Build", folded: true, members: [{ pane: a.id }, { pane: b.id }], before: null },
    ]);
    await expect(
      execute(r, ctx, { "group.add": { workspace: home.id, group: 1, target: { pane: outside.id } } }),
    ).rejects.toThrow("InvalidDestination");
    expect(topology(r)).toBe(before);
    await execute(r, ctx, { "group.ungroup": { workspace: home.id, group: 1 } });
    expect(home.agent_groups.items).toEqual([]);
    expect(r.panes).toHaveLength(3);
  } finally {
    r.destroy();
  }
});

test("terminal splits automatically create and reuse their source group", async () => {
  const { r, home } = setup();
  try {
    const source = addPane(r, home);
    const split = () =>
      r.create({
        workspace: home.id,
        cwd: "/tmp",
        cols: 80,
        rows: 24,
        ...ctx,
        asleep: true,
        split: { pane: source.id, axis: "horizontal" },
      });
    const first = await split();
    const group = home.agent_groups.containing({ pane: source.id })!;
    home.agent_groups.rename(group.id, "Feature");
    const second = await split();
    expect(home.agent_groups.items).toHaveLength(1);
    expect(group.name).toBe("Feature");
    expect(group.members).toEqual([{ pane: source.id }, { pane: first }, { pane: second }]);
  } finally {
    r.destroy();
  }
});

test("moving a tab to another workspace removes its old subgroup membership", async () => {
  const { r, home, away } = setup();
  try {
    const first = addPane(r, home),
      second = addPane(r, home);
    const group = home.agent_groups.join({ pane: second.id }, { pane: first.id });
    await execute(r, ctx, { "tab.move": { target: location(r, second.id).tab, destination: { workspace: away.id } } });
    expect(group.members).toEqual([{ pane: first.id }]);
    expect(away.agent_groups.items).toEqual([]);
    expect(r.workspaces.owner(second.id)?.id).toBe(away.id);
  } finally {
    r.destroy();
  }
});

test("moving a folded subgroup transfers its conversations and preserves unrelated splits", async () => {
  const { r, home, away } = setup();
  const first = addPane(r, home),
    kept = addPane(r, home, first.id),
    second = addPane(r, home, first.id),
    anotherTab = addPane(r, home),
    anotherId = location(r, anotherTab.id).tab,
    originalId = location(r, first.id).tab,
    client = new FakeClient(),
    headless = new Session(10, "codex", "/tmp", client);
  headless.workspace_id = home.id;
  headless.apply(r.conversations, { kind: "conversation", session: "thread", parent: null, role: null, shown: true });
  r.sessions.push(headless);
  const group = home.agent_groups.create("Build");
  group.folded = true;
  group.members = [{ pane: first.id }, { pane: second.id }, { pane: anotherTab.id }, { headless: headless.id }];
  const existing = away.agent_groups.create("Existing");
  const cmd = (destination: number) => ({
    "group.transfer": { workspace: home.id, group: group.id, destination },
  });
  try {
    const before = topology(r);
    await expect(moveGroup(r, cmd(home.id))).rejects.toThrow("InvalidDestination");
    await expect(moveGroup(r, cmd(99))).rejects.toThrow("NoWorkspace");
    expect(topology(r)).toBe(before);
    expect(home.agent_groups.items).toEqual([group]);
    const result = await moveGroup(r, cmd(away.id));
    expect(result).toMatchObject({ workspace: away.id, pane: first.id, group: 2 });
    expect(home.agent_groups.items).toEqual([]);
    expect(away.agent_groups.items).toEqual([existing, { ...group, id: 2, before: null }]);
    expect(location(r, kept.id)).toMatchObject({ workspace: home.id, tab: originalId });
    expect(location(r, first.id).tab).not.toBe(originalId);
    expect(location(r, second.id).tab).toBe(location(r, first.id).tab);
    expect(location(r, anotherTab.id)).toMatchObject({ workspace: away.id, tab: anotherId });
    expect(r.pane(first.id)).toBe(first);
    expect(headless.workspace_id).toBe(away.id);
    expect(client.closed).toBe(false);
  } finally {
    r.destroy();
  }
});

test("empty subgroups can move without creating tabs", async () => {
  const { r, home, away } = setup();
  const group = home.agent_groups.create("Empty");
  try {
    const before = topology(r);
    const result = await moveGroup(r, {
      "group.transfer": { workspace: home.id, group: group.id, destination: away.id },
    });
    expect(result).toMatchObject({ workspace: away.id, pane: 0, group: 1 });
    expect(home.agent_groups.items).toEqual([]);
    expect(away.agent_groups.items).toEqual([group]);
    expect(topology(r)).toBe(before);
  } finally {
    r.destroy();
  }
});

test("hidden helpers stay in CLI snapshots but leave viewer panes, layouts and agent navigation", () => {
  const { r, home } = setup();
  try {
    const visible = addPane(r, home),
      hidden = addPane(r, home);
    visible.attachment.select(r.conversations.get("claude", "visible"));
    hidden.attachment.select(r.conversations.get("codex", "hidden"));
    hidden.hidden = true;
    r.rememberAgent(visible.id, "claude");
    r.rememberAgent(hidden.id, "codex");
    expect(r.lastAgent(home)).toBe("claude");
    const view = viewerSnapshot(r);
    expect(view.panes.map(p => p.id)).toEqual([visible.id]);
    expect(view.workspaces[0].model.tabForPane(hidden.id)).toBeNull();
    expect(view.workspaces[0].model.tabForPane(visible.id)).not.toBeNull();
    expect(view.conversations.map(c => c.id)).not.toContain(hidden.attachment.actor!.id);
    expect(r.agentTargets(home)).toEqual([{ pane: visible.id }]);
    expect(snapshot(r).panes.find(p => p.id === hidden.id)).toMatchObject({ hidden: true });
    expect(home.model.tabForPane(hidden.id)).not.toBeNull();
  } finally {
    r.destroy();
  }
});

test("agent.resume reuses an already-open conversation pane instead of spawning a duplicate", async () => {
  const { r, home, away } = setup();
  try {
    const session = "87c5a4a9-d23b-4769-9493-9d8c6a92c4e8",
      existing = addPane(r, away),
      actor = r.conversations.get("antigravity", session);
    existing.attachment.select(actor);
    const resume = (asleep: boolean) =>
      execute(r, ctx, {
        "agent.resume": {
          workspace: home.id,
          cwd: "/tmp",
          provider: "antigravity",
          session,
          asleep,
          name: "",
          account: "",
        },
      });
    // Live pane is returned as-is without creating a second pane.
    expect(await resume(false)).toMatchObject({ pane: existing.id, workspace: away.id });
    expect(r.panes).toHaveLength(1);
    // Dormant pane stays asleep for asleep resumes and wakes for active resumes.
    existing.dormant = true;
    existing.terminal.exited = true;
    const wake = spyOn(r, "wake").mockResolvedValue(undefined);
    expect(await resume(true)).toMatchObject({ pane: existing.id, workspace: away.id });
    expect(wake).not.toHaveBeenCalled();
    expect(await resume(false)).toMatchObject({ pane: existing.id, workspace: away.id });
    expect(wake).toHaveBeenCalledWith(existing.id, ctx, false);
    expect(r.panes).toHaveLength(1);
    // An exited non-dormant pane no longer blocks resuming a fresh pane.
    existing.dormant = false;
    const reopened = await resume(true);
    expect(reopened.pane).not.toBe(existing.id);
    expect(r.panes).toHaveLength(2);
  } finally {
    r.destroy();
  }
});
