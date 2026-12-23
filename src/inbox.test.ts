import { expect, test } from "bun:test";
import { items } from "./inbox";
import { Registry } from "./task_registry";
import { Popup } from "./automations_popup";
import { Writer } from "./text";
const chat = {
  workspace: 1,
  model: "gpt-6-astra",
  context: { at: 1, used: 34567, window: 200000 },
  usage: { known: false, partial: false, tokens: { input: 0, output: 0 } },
  agent: {
    provider: "codex" as const,
    session: "abc",
    state: "idle",
    attention: "finished",
    last_message_at: Date.now(),
    name: "Work",
    activity: "checked",
    recent_activity: "",
    pull_requests: [],
  },
};
test("inbox keeps interrupted tasks and command evidence without a replay action", () => {
  const r = new Registry(),
    a = r.add({ workspace: 1, kind: "agent", name: "a" }),
    b = r.add({ workspace: 2, kind: "command", name: "tests" });
  a.identity = { pane: 1, generation: 2n, provider: "codex", session: "abc" };
  a.state = "interrupted";
  a.updated = a.created + 5000;
  b.state = "failed";
  b.exit_code = 2;
  b.output = "failure\x1b[3m";
  const now = Date.now(),
    rows = items([a, b], [chat], now);
  expect(rows).toHaveLength(2);
  expect(rows[0]).toMatchObject({ chat: { session: "abc" }, elapsed: 5000, status: "interrupted" });
  expect(rows[0].resources).toContain("34567/200000");
  expect(rows[1].chat).toBeNull();
  expect(rows[1].evidence).toContain("exit 2");
  expect(rows[1].evidence).not.toContain("\x1b");
  expect(items([a, b], [chat], now, 2)).toHaveLength(1);
  b.state = "running";
  expect(items([b], [], now)).toEqual([]);
});
test("inbox excludes untracked chats and scrolls with hit testing", () => {
  const now = Date.now(),
    registry = new Registry();
  expect(items([], [chat], now)).toEqual([]);
  const tasks = Array.from({ length: 20 }, (_, i) => {
    const task = registry.add({ workspace: 1, kind: "command", name: "Work " + i });
    task.state = "completed";
    task.updated = now - i;
    return task;
  });
  const rows = items(tasks, [chat], now);
  const popup = new Popup();
  popup.toggleInbox();
  popup.inbox = rows;
  popup.move(100);
  const w = new Writer(),
    box = popup.draw(w, 90, 20);
  expect(w.buffered()).toContain("Work 19");
  expect(popup.hit(box, box.x + 4, box.y + 12)).toBe(19);
  popup.toggleInbox();
  expect(popup.inbox).toBeNull();
  expect(popup.selected).toBe(0);
});
