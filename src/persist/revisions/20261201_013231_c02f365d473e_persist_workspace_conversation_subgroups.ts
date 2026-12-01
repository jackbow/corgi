import type { Revision } from "../formats";

export const revision: Revision = {
  id: "c02f365d473e",
  parent: "401777a013d6",
  description: "Persist workspace conversation subgroups",
  // Missing groups default to empty; older readers ignore the additive field.
  up: value => value,
  down: value => value,
};
