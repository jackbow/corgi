import { expect, test } from "bun:test";
import { parse } from "./group_cli";

test("group commands scope mutations to the caller or an explicit workspace", () => {
  expect(parse(["group", "create", "Research"], 3).command).toEqual({
    "group.create": { workspace: 0, name: "Research" },
  });
  expect(parse(["group", "add", "2", "current", "--workspace", "1"], 3).command).toEqual({
    "group.add": { workspace: 1, group: 2, target: { pane: 3 } },
  });
  expect(parse(["group", "add", "2", "headless:4", "--workspace", "1"]).command).toEqual({
    "group.add": { workspace: 1, group: 2, target: { headless: 4 } },
  });
  expect(parse(["group", "fold", "2", "--workspace", "1"]).command).toEqual({
    "group.fold": { workspace: 1, group: 2, folded: true },
  });
  expect(parse(["group", "unfold", "2"], 3).command).toEqual({
    "group.fold": { workspace: 0, group: 2, folded: false },
  });
  expect(() => parse(["group", "list"])).toThrow("MissingWorkspace");
  expect(() => parse(["group", "add", "2", "current"])).toThrow("NoCallerPane");
  expect(() => parse(["group", "rename", "2"], 3)).toThrow("Usage");
  expect(parse(["group", "move", "2", "--before", "headless:4"], 3).command).toEqual({
    "group.move": { workspace: 0, group: 2, before: { headless: 4 }, before_group: null },
  });
  expect(parse(["group", "move", "2", "--before-group", "5"], 3).command).toEqual({
    "group.move": { workspace: 0, group: 2, before: null, before_group: 5 },
  });
  expect(() => parse(["group", "move", "2", "--before", "3", "--before-group", "4"], 3)).toThrow("Usage");
});
