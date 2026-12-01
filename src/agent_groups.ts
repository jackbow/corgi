import { equal, key, type Target } from "./agent_order";
import { boundLabel, max_label } from "./layout";
const label = (value: string) => boundLabel(value.trim(), true, max_label);
export function name(value: string): string {
  const cleaned = label(value);
  if (!cleaned) throw Error("InvalidName");
  return cleaned;
}

export interface Group {
  id: number;
  name: string;
  folded: boolean;
  members: Target[];
  /** Empty groups sit before this agent, or at the workspace's end. */
  before?: Target | null;
}

/** Named, single-level groups within a workspace. */
export class Groups {
  items: Group[] = [];
  slice(): Group[] {
    return structuredClone(this.items);
  }
  static restore(value: unknown): Groups {
    const groups = new Groups(),
      seen = new Set<string>();
    if (!Array.isArray(value)) throw Error("InvalidAgentGroups");
    for (const group of value) {
      if (
        !group ||
        !Number.isSafeInteger(group.id) ||
        group.id <= 0 ||
        groups.items.some(g => g.id === group.id) ||
        typeof group.name !== "string" ||
        !label(group.name) ||
        typeof group.folded !== "boolean" ||
        !Array.isArray(group.members)
      )
        throw Error("InvalidAgentGroups");
      for (const target of group.members) {
        if (
          !target ||
          typeof target !== "object" ||
          Object.keys(target).length !== 1 ||
          !("pane" in target || "headless" in target) ||
          !Number.isInteger("pane" in target ? target.pane : target.headless) ||
          ("pane" in target ? target.pane : target.headless) <= 0 ||
          ("pane" in target ? target.pane : target.headless) > 0xffffffff ||
          seen.has(key(target))
        )
          throw Error("InvalidAgentGroups");
        seen.add(key(target));
      }
      if (
        group.before != null &&
        (typeof group.before !== "object" ||
          Object.keys(group.before).length !== 1 ||
          !("pane" in group.before || "headless" in group.before) ||
          !Number.isSafeInteger("pane" in group.before ? group.before.pane : group.before.headless) ||
          ("pane" in group.before ? group.before.pane : group.before.headless) <= 0 ||
          ("pane" in group.before ? group.before.pane : group.before.headless) > 0xffffffff)
      )
        throw Error("InvalidAgentGroups");
      groups.items.push({
        id: group.id,
        name: label(group.name),
        folded: group.folded,
        members: structuredClone(group.members),
        before: group.before ? { ...group.before } : null,
      });
    }
    return groups;
  }
  containing(target: Target): Group | undefined {
    return this.items.find(g => g.members.some(member => equal(member, target)));
  }
  create(name: string): Group {
    const cleaned = label(name);
    if (!cleaned) throw Error("InvalidName");
    const group = {
      id: Math.max(0, ...this.items.map(g => g.id)) + 1,
      name: cleaned,
      folded: false,
      members: [] as Target[],
      before: null,
    };
    this.items.push(group);
    return group;
  }
  named(value: string): Group | undefined {
    const found = this.items.filter(group => group.name === name(value));
    if (found.length > 1) throw Error("AmbiguousAgentGroup");
    return found[0];
  }
  add(id: number, target: Target): void {
    const group = this.get(id);
    if (this.containing(target) === group) return;
    this.remove(target);
    group.members.push(target);
  }
  get(id: number): Group {
    const group = this.items.find(g => g.id === id);
    if (!group) throw Error("NoAgentGroup");
    return group;
  }
  join(target: Target, other: Target): Group {
    if (equal(target, other)) throw Error("InvalidDestination");
    let group = this.containing(other);
    if (group?.members.some(member => equal(member, target))) return group;
    this.remove(target);
    if (!group) {
      group = this.create("New group");
      group.members.push(other);
    }
    group.members.push(target);
    return group;
  }
  remove(target: Target): void {
    for (const group of this.items) group.members = group.members.filter(member => !equal(member, target));
  }
  retain(live: Target[]): boolean {
    const keys = new Set(live.map(key));
    let changed = false;
    for (const group of this.items) {
      const members = group.members.filter(member => keys.has(key(member)));
      changed ||= members.length !== group.members.length;
      group.members = members;
      if (group.before && !keys.has(key(group.before))) {
        group.before = null;
        changed = true;
      }
    }
    return changed;
  }
  rename(id: number, name: string): void {
    const cleaned = label(name);
    if (!cleaned) throw Error("InvalidName");
    this.get(id).name = cleaned;
  }
  ungroup(id: number): void {
    this.get(id);
    this.items = this.items.filter(group => group.id !== id);
  }
}
