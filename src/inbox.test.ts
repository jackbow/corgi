import { expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { titles, briefs, items, summary, Visits, type Item } from "./inbox";
import { Registry } from "./task_registry";
import { Popup } from "./automations_popup";
import { Writer, displayWidth } from "./text";
const workspaces = [
  { id: 1, name: "pr-review" },
  { id: 2, name: "briefs" },
];
test("ready briefs and completed watcher reviews share one row per chat", async () => {
  const dir = mkdtempSync(join(tmpdir(), "inbox-"));
  try {
    const file = join(dir, "runs.sqlite");
    const db = new Database(file);
    db.exec(`CREATE TABLE runs(id,kind,title,session); CREATE TABLE history(run,status,at);
   INSERT INTO runs VALUES(1,'meeting','Prep · Planning · Dec 23','abc'),(2,'sweep','Wiki cleanup','draft');
   INSERT INTO history VALUES(1,'ready','2026-12-23T15:01:00Z'),(1,'submitted','2026-12-23T16:00:00Z'),(2,'failed','2026-12-23T15:10:00Z');`);
    db.close();
    const visits = new Visits(join(dir, "state")),
      reader = visits.reader();
    expect(reader("abc", 0)).toBeNull();
    expect(reader("abc", Date.now() + 1000)).toBe(false);
    visits.observe("elsewhere", "abc");
    expect(reader("abc", 0)).toBeNull();
    visits.observe("briefs", "abc");
    const r = new Registry(),
      task = r.add({ workspace: 1, kind: "agent", name: "review-Whatnot-Inc-admin3-234-abcdef01" });
    task.identity = { provider: "codex", session: "def", generation: 1n, pane: 5 };
    task.updated = 1;
    task.state = "completed";
    const get = (workspace = 0) =>
      items(
        [task, { ...task, name: "tests", identity: { ...task.identity!, session: "other" } }],
        briefs(file),
        workspaces,
        new Visits(join(dir, "state")).reader(),
        async () => ["Fix picker"],
        workspace,
      );
    const rows = await get();
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({
      kind: "Meeting prep",
      topic: "Planning · Dec 23",
      opened: true,
      completed: Date.parse("2026-12-23T15:01:00Z"),
    });
    expect(rows[1]).toMatchObject({ kind: "PR review", topic: "#234 Fix picker", opened: null });
    expect(await get(1)).toEqual([rows[1]]);
    task.state = "running";
    expect(await get(1)).toEqual([]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
test("one line per chat, long topics fit and scrolling selects the row under the pointer", () => {
  const popup = new Popup();
  popup.toggleInbox();
  const rows: Item[] = Array.from({ length: 25 }, (_, i) => ({
    kind: "Daily review",
    topic: "Report " + i + " 例".repeat(60),
    opened: false,
    completed: Date.now(),
    chat: { provider: "codex", workspace: 2, session: String(i) },
  }));
  expect(displayWidth(summary(rows[0], 70))).toBe(70);
  popup.inbox = rows;
  popup.move(100);
  const w = new Writer(),
    box = popup.draw(w, 90, 20);
  expect(w.buffered()).toContain("Report 24");
  expect(popup.hit(box, box.x + 4, box.y + box.h - 3)).toBe(24);
  expect(popup.hit(box, box.x + 4, box.y + box.h - 4)).toBe(23);
});

test("PR topics use a single cached lookup with an offline fallback", async () => {
  const req = [{ repo: "admin3", number: "123", session: "abc", completed: 1 }];
  expect(
    await titles(req, async () => {
      throw Error("offline");
    }),
  ).toEqual([]);
  const { Output } = await import("./subprocess");
  const found = await titles(req, async args => {
    expect(args.join(" ")).toContain("pullRequest(number:123)");
    return new Output(
      { exited: 0 },
      Buffer.from(JSON.stringify({ data: { p0: { pullRequest: { title: "Panel refresh" } } } })),
      Buffer.alloc(0),
    );
  });
  expect(found).toEqual(["Panel refresh"]);
});
