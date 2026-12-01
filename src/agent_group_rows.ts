import type { Group } from "./agent_groups";
import * as sidebar from "./sidebar";
import * as viewerRef from "./viewer_ref";
import type { Item } from "./agent_sections";

export interface Workspace {
  workspace: viewerRef.Workspace;
  groups: Group[];
}
/** A group follows its most urgent child into a single activity section. */
export function alignSections(items: Item[], workspaces: Workspace[]): void {
  const priority = ["starred", "working", "ready", "idle", "done"];
  for (const { workspace, groups } of workspaces)
    for (const group of groups) {
      const machine = viewerRef.parts(workspace).machine;
      const targets = new Set(
        group.members.map(t =>
          "pane" in t ? viewerRef.pane(machine, t.pane) : viewerRef.headless(machine, t.headless),
        ),
      );
      const children = items.filter(
        item => item.workspace === workspace && sidebar.isAgent(item.entry.target) && targets.has(item.entry.target),
      );
      const first = children.toSorted(
        (a, b) =>
          priority.indexOf(a.pin !== null ? "starred" : a.section) -
          priority.indexOf(b.pin !== null ? "starred" : b.section),
      )[0];
      if (!first) continue;
      for (const child of children) {
        child.section = first.section;
        child.pin = first.pin;
        child.checkout = first.checkout;
      }
    }
}
export function arrange(entries: sidebar.Entry[], workspaces: Workspace[], unfolded = false): sidebar.Entry[] {
  const membership = new Map<sidebar.Target, { group: Group; workspace: viewerRef.Workspace }>();
  for (const { workspace, groups } of workspaces) {
    const machine = viewerRef.parts(workspace).machine;
    for (const group of groups)
      for (const target of group.members)
        membership.set(
          "pane" in target ? viewerRef.pane(machine, target.pane) : viewerRef.headless(machine, target.headless),
          { group, workspace },
        );
  }
  const result: sidebar.Entry[] = [],
    shown = new Set<string>();
  const members = new Map<Group, sidebar.Entry[]>();
  for (const entry of entries) {
    const group = membership.get(entry.target)?.group;
    if (!group) continue;
    const children = members.get(group) ?? [];
    children.push(entry);
    members.set(group, children);
  }
  for (const entry of entries) {
    const member = membership.get(entry.target);
    if (!member) {
      result.push(entry);
      continue;
    }
    const { group, workspace } = member,
      key = `${workspace}/${group.id}`;
    if (shown.has(key)) continue;
    shown.add(key);
    const children = members.get(group)!;
    const folded = !unfolded && group.folded;
    result.push(
      sidebar.entry({
        target: { subgroup: group.id, workspace },
        name: group.name,
        section: entry.section,
        last_message_at: Math.max(0, ...children.map(e => e.last_message_at)),
        focused: folded && children.some(e => e.focused),
        group: {
          agents: children.length,
          working: children.filter(e => e.state === "working").length,
          attention: children.filter(e => e.attention !== "none").length,
          folded,
          current: children.some(e => e.focused),
        },
      }),
    );
    if (!folded)
      result.push(
        ...children.map((child, i) => ({ ...child, subgroup: group.id, subgroup_end: i === children.length - 1 })),
      );
  }
  for (const { workspace, groups } of workspaces)
    for (const group of groups) {
      if (group.members.length !== 0) continue;
      const at = result.findIndex(e => sidebar.isGroup(e.target) && e.target.group === workspace);
      if (at >= 0 && result[at].group.folded) continue;
      const target =
        group.before == null
          ? null
          : "pane" in group.before
            ? viewerRef.pane(viewerRef.parts(workspace).machine, group.before.pane)
            : viewerRef.headless(viewerRef.parts(workspace).machine, group.before.headless);
      let destination = target === null ? -1 : result.findIndex(e => e.target === target);
      if (destination < 0 && target !== null) {
        const parent = membership.get(target);
        if (parent)
          destination = result.findIndex(
            e =>
              sidebar.isSubgroup(e.target) &&
              e.target.workspace === parent.workspace &&
              e.target.subgroup === parent.group.id,
          );
      }
      if (destination >= 0 && result[destination].subgroup !== undefined) {
        const id = result[destination].subgroup;
        while (destination > 0 && result[destination].subgroup === id) destination--;
      }
      if (destination < 0) {
        destination = at < 0 ? result.length : at + 1;
        if (at >= 0) while (destination < result.length && !sidebar.isGroup(result[destination].target)) destination++;
      }
      result.splice(
        destination,
        0,
        sidebar.entry({
          target: { subgroup: group.id, workspace },
          name: group.name,
          group: { agents: 0, working: 0, attention: 0, folded: group.folded && !unfolded, current: false },
        }),
      );
    }
  // Moving members together can leave a checkout heading without rows.
  return result.filter(
    (entry, i) =>
      !sidebar.isSubhead(entry.target) ||
      (result[i + 1] &&
        !sidebar.isSubhead(result[i + 1].target) &&
        !sidebar.isSection(result[i + 1].target) &&
        !sidebar.isGroup(result[i + 1].target)),
  );
}
