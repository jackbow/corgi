import type { Revision } from "../formats";

export const revision: Revision = {
  id: "9d8d1ab10edf",
  parent: "b6541d23de07",
  description: "Persist hidden helper panes",
  // Older state defaults to visible; older readers ignore the flag.
  up: value => value,
  down: value => value,
};
