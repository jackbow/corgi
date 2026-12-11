import type { Revision } from "../formats";

export const revision: Revision = {
  id: "5a7b20b69bc1",
  parent: "7a581dc83991",
  description: "Guard pending fork messages during live handoff",
  up: value => value,
  down: value => {
    const data = value as { runtime?: { tasks?: { tasks: Record<string, unknown>[] } } } | null;
    for (const task of data?.runtime?.tasks?.tasks ?? []) {
      if (!task.fork_source) continue;
      if (!task.identity && !task.delivered && task.prompt) {
        task.state = "interrupted";
        task.reason = "fork_unconfirmed";
        task.prompt = "";
      }
      delete task.fork_source;
    }
    return value;
  },
};
