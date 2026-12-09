import type { Revision } from "../formats";

export const revision: Revision = {
  id: "9917d88f72fb",
  parent: "0a015b06dd9f",
  description: "Preserve paused turns and recovery events across reload",
  up: value => value,
  down: value => value,
};
