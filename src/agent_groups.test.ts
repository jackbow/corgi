import { expect, test } from "bun:test";
import { Groups } from "./agent_groups";

test("joining creates a group, reuses it on split, and moves members without nesting", () => {
  const groups = new Groups(),
    a = { pane: 1 },
    b = { pane: 2 },
    c = { headless: 1 };
  const first = groups.join(b, a);
  groups.rename(first.id, "Implementation");
  expect(groups.join(c, b)).toBe(first);
  expect(groups.items).toHaveLength(1);
  const other = groups.create("Review");
  groups.add(other.id, b);
  expect(first.members).toEqual([a, c]);
  expect(other.members).toEqual([b]);
  groups.remove(c);
  expect(first.members).toEqual([a]);
  expect(() => groups.join(a, a)).toThrow("InvalidDestination");
  groups.ungroup(first.id);
  expect(groups.containing(a)).toBeUndefined();
});
test("groups restore names, fold state and membership without sharing references", () => {
  const groups = new Groups(),
    group = groups.join({ pane: 2 }, { pane: 1 });
  groups.rename(group.id, "検証 🐶");
  group.folded = true;
  const saved = groups.slice(),
    restored = Groups.restore(saved);
  expect(restored.slice()).toEqual(saved);
  saved[0].members.length = 0;
  expect(restored.items[0].members).toHaveLength(2);
  expect(() => Groups.restore([{ ...group, members: [{ pane: -1 }] }])).toThrow("InvalidAgentGroups");
  expect(() => Groups.restore([group, { ...group, id: 2 }])).toThrow("InvalidAgentGroups");
  expect(() => groups.rename(group.id, "")).toThrow("InvalidName");
  expect(() => Groups.restore([{ ...group, before: { pane: -1 } }])).toThrow("InvalidAgentGroups");
  expect(Groups.restore([{ ...group, before: { headless: 5 } }]).get(group.id).before).toEqual({ headless: 5 });
});
