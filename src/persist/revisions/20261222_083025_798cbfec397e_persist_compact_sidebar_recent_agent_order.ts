import type { Revision } from "../formats";

export const revision: Revision = {
  id: "798cbfec397e",
  parent: "5a7b20b69bc1",
  description: "Persist compact sidebar recent agent order",
  // Older checkpoints seed recent_order from agent_order on restore; older builds ignore it.
  up: value => value,
  down: value => value,
};
