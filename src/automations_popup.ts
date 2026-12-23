import { execFile } from "node:child_process";
import { homedir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import * as dropdown from "./dropdown";
import { Rect } from "./layout";
import { Style, type Token } from "./palette";
import { Writer, ellipsis, displayWidth } from "./text";

const execute = promisify(execFile);
const script = join(homedir(), "wiki/tools/daily/briefs.py");
async function briefs(...args: string[]) {
  return (
    await execute(
      join(homedir(), ".local/bin/uv"),
      ["run", "--offline", "--no-project", "python", "-B", script, ...args],
      { timeout: 45000 },
    )
  ).stdout;
}
export async function openChat(run: number, viewer: number) {
  await briefs("open-in-viewer", String(run), String(viewer));
}
import { summary, type Item } from "./inbox";
interface Job {
  name: string;
  next: string;
  status: string;
  last: string;
  notification: string;
  detail: string;
  chat: string;
  run: number | null;
}
export class Popup {
  jobs: Job[] = [];
  inbox: Item[] | null = null;
  private start = 0;
  toggleInbox() {
    this.inbox = this.inbox ? null : [];
    this.start = this.selected = 0;
    this.message = this.inbox ? "Loading inbox…" : "";
    this.checked = 0;
  }
  private visible(b: Rect) {
    return Math.max(1, Math.floor((b.h - 5) / 3));
  }
  private offset(b: Rect) {
    const count = this.visible(b);
    return (this.start = Math.max(
      0,
      Math.min(this.selected, Math.max(this.start, this.selected - count + 1), (this.inbox?.length ?? 0) - count),
    ));
  }
  selected = 0;
  message = "Loading…";
  private checked = 0;
  private loading = false;
  async refresh(redraw: () => void) {
    if (this.inbox || this.loading || Date.now() - this.checked < 15000) return;
    this.loading = true;
    try {
      const rows = JSON.parse(await briefs("status-json"));
      if (
        !Array.isArray(rows) ||
        !rows.every(
          r =>
            r &&
            ["name", "next", "status", "last", "notification", "detail", "chat"].every(k => typeof r[k] === "string") &&
            (r.run === null || Number.isSafeInteger(r.run)),
        )
      )
        throw Error();
      this.jobs = rows;
      if (!this.inbox) this.message = "";
    } catch {
      if (!this.inbox) this.message = "Briefs status is unavailable";
    } finally {
      this.checked = Date.now();
      this.loading = false;
      redraw();
    }
  }
  bounds(width: number, height: number) {
    const w = Math.min(90, Math.max(0, width - 2)),
      h = Math.max(0, Math.min(this.inbox ? 32 : Math.max(19, 5 + this.jobs.length * 4), height - 2));
    return new Rect(Math.floor((width - w) / 2), Math.floor((height - h) / 2), w, h);
  }
  stride(b: Rect) {
    return Math.max(1, Math.floor((b.h - 5) / Math.max(1, this.jobs.length)));
  }
  hit(b: Rect, x: number, y: number) {
    if (this.inbox) {
      const row = Math.floor((y - b.y - 3) / 3),
        i = this.offset(b) + row;
      return x > b.x &&
        x < b.x + b.w - 1 &&
        row >= 0 &&
        row < this.visible(b) &&
        y < b.y + b.h - 2 &&
        i < this.inbox.length
        ? i
        : null;
    }
    const i = this.stride(b) < 3 ? this.selected : Math.floor((y - b.y - 3) / this.stride(b));
    return y >= b.y + 3 && x > b.x && x < b.x + b.w - 1 && y < b.y + b.h - 2 && i >= 0 && i < this.jobs.length
      ? i
      : null;
  }
  move(delta: number) {
    this.selected = Math.max(0, Math.min((this.inbox ?? this.jobs).length - 1, this.selected + delta));
  }
  draw(w: Writer, width: number, height: number) {
    const b = this.bounds(width, height);
    if (b.w < 6 || b.h < 5) return b;
    dropdown.draw(w, b, []);
    const ink = (fg: Token, bold = false) => new Style({ fg, bg: "surface", bold }).sgr();
    const put = (x: number, y: number, value: string, fg: Token, bold = false, end = b.w - 2) => {
      if (y < 1 || y >= b.h - 1 || end <= x) return;
      w.write(
        w.cup(b.y + y + 1, b.x + x + 1) +
          ink(fg, bold) +
          ellipsis(value.replace(/[\x00-\x1f\x7f-\x9f]/g, " "), end - x),
      );
    };
    if (this.inbox) {
      const first = this.offset(b),
        n = this.inbox.length;
      put(
        2,
        1,
        "Review inbox   " + (n ? this.selected + 1 : 0) + "/" + n + "     I  Automations     Esc  close",
        "strong",
        true,
      );
      this.inbox.slice(first, first + this.visible(b)).forEach((item, j) => {
        const y = 3 + j * 3,
          active = j + first === this.selected;
        put(2, y, (active ? "› " : "  ") + summary(item), active ? "accent" : "strong", active);
        put(4, y + 1, item.evidence || "No recorded output", "muted");
        put(4, y + 2, new Date(item.updated).toLocaleString() + "   " + item.resources, "faint");
      });
      const selected = this.inbox[this.selected];
      put(
        2,
        b.h - 2,
        this.message ||
          (!n
            ? "Inbox empty"
            : "↑↓ select   " +
              (selected.chat ? "↵ resume chat   " : "") +
              (selected.task ? "corgi task get " + selected.task : "")),
        "accent",
      );
      w.write("\x1b[0m\x1b[?25l");
      return b;
    }
    put(2, 1, "Automations   I  Review inbox", "strong", true, b.w >= 32 ? b.w - 13 : b.w - 2);
    if (b.w >= 32) put(b.w - 12, 1, "esc  close", "faint");
    const compact = this.stride(b) < 3,
      stride = compact ? Math.max(1, b.h - 5) : this.stride(b);
    this.jobs.forEach((job, i) => {
      if (compact && i !== this.selected) return;
      const y = 3 + (compact ? 0 : i * stride),
        selected = this.selected === i,
        state = job.status,
        status = state + (job.last && b.w >= 46 ? " · " + job.last : "");
      const right = Math.max(5, b.w - 2 - displayWidth(status));
      put(2, y, selected ? "›" : " ", "accent");
      put(4, y, job.name, "strong", true, right - 1);
      put(
        right,
        y,
        status,
        state === "failed" ? "hot" : state === "partial" ? "warm" : state === "ready" ? "accent" : "muted",
      );
      if (stride >= 2) put(4, y + 1, "Next   " + job.next, "muted");
      if (stride >= 3)
        put(4, y + 2, job.run ? "Open   " + job.chat + " ↗" : "No chat yet", job.run ? "accent" : "faint");
    });
    const job = this.jobs[this.selected];
    const footer =
      this.message ||
      job?.detail ||
      (job?.notification ? "Notification " + job.notification : "↑↓ select   ↵ open chat");
    put(2, b.h - 2, footer, "muted");
    w.write("\x1b[0m\x1b[?25l");
    return b;
  }
}
