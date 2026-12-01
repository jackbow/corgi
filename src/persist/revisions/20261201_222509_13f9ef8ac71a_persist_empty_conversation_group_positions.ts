import type { Revision } from "../formats";

export const revision: Revision = {
  id: "13f9ef8ac71a",
  parent: "c02f365d473e",
  description: "Persist empty conversation group positions",
  // Missing positions default to the end; older readers ignore them.
  up: value => value,
  down: value => value,
};
