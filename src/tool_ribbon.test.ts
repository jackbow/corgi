import { expect, test } from "bun:test";
import { at, items, nextPage } from "./tool_ribbon";
import { Popup } from "./automations_popup";
import { Writer } from "./text";
import { attached } from "./fixtures/viewer";

test("ribbon pages expose every tool at narrow widths and hit the rendered labels", () => {
  let start = 0;
  const seen = new Set();
  do {
    const page = items(38, start, "cmux");
    for (const i of page) {
      expect(at(page, i.end - 1)).toBe(i.target);
      seen.add(i.target);
    }
    start = nextPage(page);
  } while (start !== 0);
  expect(seen.size).toBe(8);
  expect(items(160, 0, "cmux")[0].key).toBe("⌘⌥A");
});
test("popup uses matching row bounds for clicks and selected jobs", () => {
  const popup = new Popup();
  popup.jobs = ["Meeting prep", "Daily review", "Strategy brief", "Wiki cleanup"].map((name, i) => ({
    name,
    status: "ready",
    last: "Wed",
    next: "Thu",
    notification: "submitted",
    detail: "",
    chat: "Brief",
    run: i + 1,
  }));
  const w = new Writer();
  const b = popup.draw(w, 90, 25);
  expect(w.buffered()).toContain("Meeting prep");
  for (const [i, job] of popup.jobs.entries()) {
    expect(popup.hit(b, b.x + 4, b.y + 3 + i * popup.stride(b) + 2)).toBe(i);
    expect(w.buffered()).toContain(job.name);
  }
});
test("hiding the tool ribbon returns its row to the pane layout", async () => {
  const view = attached(100, 30);
  view.setScreenRows(30);
  expect(view.height).toBe(29);
  await view.perform({ name: "tool-ribbon" });
  expect(view.height).toBe(30);
  await view.perform({ name: "tool-ribbon" });
  expect(view.height).toBe(29);
  await view.perform({ name: "automations" });
  expect(view.automations).not.toBeNull();
  await view.perform({ name: "automations" });
  expect(view.automations).toBeNull();
});
