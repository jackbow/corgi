import { expect, test } from "bun:test";
import { arrange, alignSections } from "./agent_group_rows";
import { Groups } from "./agent_groups";
import { entry } from "./sidebar";
import * as ref from "./viewer_ref";
import type { Item } from "./agent_sections";

test("groups gather children, expose the newest timestamp, and fold without changing source rows", () => {
  const groups = new Groups(),
    group = groups.join({ pane: 2 }, { pane: 1 }),
    workspace = ref.workspace(0, 1),
    config = [{ workspace, groups: groups.items }],
    rows = [
      entry({ target: ref.pane(0, 1), last_message_at: 100 }),
      entry({ target: ref.pane(0, 3) }),
      entry({ target: ref.pane(0, 2), last_message_at: 300, focused: true }),
    ];
  expect(arrange(rows, config).map(e => e.target)).toEqual([
    { subgroup: group.id, workspace },
    ref.pane(0, 1),
    ref.pane(0, 2),
    ref.pane(0, 3),
  ]);
  expect(arrange(rows, config)[0].last_message_at).toBe(300);
  group.folded = true;
  const folded = arrange(rows, config);
  expect(folded.map(e => e.target)).toEqual([{ subgroup: group.id, workspace }, ref.pane(0, 3)]);
  expect(folded[0].focused).toBe(true);
  expect(folded[0].group.agents).toBe(2);
  expect(arrange(rows, config, true)).toHaveLength(4);
  expect(rows).toHaveLength(3);
});
test("group identity stays on its owning machine", () => {
  const groups = new Groups();
  groups.join({ pane: 2 }, { pane: 1 });
  const rows = [0, 1].flatMap(machine => [1, 2].map(id => entry({ target: ref.pane(machine, id) })));
  const result = arrange(rows, [{ workspace: ref.workspace(1, 1), groups: groups.items }]);
  expect(result.slice(0, 2).map(e => e.target)).toEqual([ref.pane(0, 1), ref.pane(0, 2)]);
  expect(result[2].target).toEqual({ subgroup: 1, workspace: ref.workspace(1, 1) });
});
test("a group's working child keeps all its members in the working section", () => {
  const groups = new Groups();
  groups.join({ pane: 2 }, { pane: 1 });
  const workspace = ref.workspace(0, 1),
    items: Item[] = ["idle", "working"].map((section, i) => ({
      key: `p${i}`,
      workspace,
      entry: entry({ target: ref.pane(0, i + 1) }),
      checkout: null,
      section: section as "idle" | "working",
      since: 0,
      pin: null,
      rank: i,
    }));
  alignSections(items, [{ workspace, groups: groups.items }]);
  expect(items.map(i => i.section)).toEqual(["working", "working"]);
});

test("a newly created empty subgroup is visible as a drop target", () => {
  const groups = new Groups();
  const group = groups.create("Research"),
    workspace = ref.workspace(0, 1);
  const rows = arrange([], [{ workspace, groups: groups.items }]);
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({
    target: { subgroup: group.id, workspace },
    name: "Research",
    last_message_at: 0,
    group: { agents: 0 },
  });
});

test("folding a workspace also hides its empty subgroups", () => {
  const groups = new Groups();
  groups.create("Research");
  const workspace = ref.workspace(0, 1),
    header = entry({
      target: { group: workspace },
      group: { agents: 0, working: 0, attention: 0, folded: true, current: false },
    });
  expect(arrange([header], [{ workspace, groups: groups.items }])).toEqual([header]);
});

test("empty groups follow their destination across folding and can move last", () => {
  const groups = new Groups(),
    full = groups.join({ pane: 2 }, { pane: 1 }),
    empty = groups.create("Empty"),
    workspace = ref.workspace(0, 1),
    config = [{ workspace, groups: groups.items }],
    rows = [1, 2, 3].map(id => entry({ target: ref.pane(0, id) }));
  empty.before = { pane: 1 };
  for (const folded of [false, true]) {
    full.folded = folded;
    const result = arrange(rows, config);
    expect(result[0].name).toBe("Empty");
    expect(result[1].target).toEqual({ subgroup: full.id, workspace });
  }
  empty.before = null;
  expect(arrange(rows, config).at(-1)!.name).toBe("Empty");
});
