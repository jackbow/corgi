import type { Revision } from "../formats";

export const revision: Revision = {
  id: "b6541d23de07",
  parent: "13f9ef8ac71a",
  description: "Persist workspace chat archives",
  // Missing archives default to empty; older readers ignore the records.
  up: value => value,
  down: value => value,
};
