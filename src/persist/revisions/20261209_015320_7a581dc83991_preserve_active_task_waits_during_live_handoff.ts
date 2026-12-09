import type { Revision } from "../formats";

export const revision: Revision = {
  id: "7a581dc83991",
  parent: "9917d88f72fb",
  description: "Preserve active task waits during live handoff",
  up: value => value,
  down: value => {
    const { task_waits, ...previous } = value as Record<string, any>;
    const saved = previous.runtime?.tasks;
    if (task_waits?.length && saved?.tasks.length > 2304) {
      const latest = new Set(
        saved.helpers.map((helper: any) => saved.tasks.findLast((task: any) => task.pane === helper.pane)?.id),
      );
      const settled = saved.tasks.filter(
        (task: any) => !latest.has(task.id) && !["starting", "queued", "running", "blocked"].includes(task.state),
      );
      const evicted = new Set(settled.slice(0, Math.max(0, settled.length - 256)).map((task: any) => task.id));
      saved.tasks = saved.tasks.filter((task: any) => !evicted.has(task.id));
      saved.notes = saved.notes.filter((note: any) => !evicted.has(note.task));
    }
    return previous;
  },
};
