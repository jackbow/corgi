import { drawBox } from "./dialog_box";
import { Rect } from "./layout";
import { Style, keycap } from "./palette";
import { Writer, displayWidth, ellipsis, wrap } from "./text";

const actions = [
  { choice: "dismiss", key: "↵/Esc", label: "Dismiss" },
  { choice: "continue", key: "R", label: "Resume chat" },
  { choice: "fresh", key: "F", label: "Start fresh" },
  { choice: "clear", key: "C", label: "Clear" },
] as const;
export type Choice = (typeof actions)[number]["choice"];

export class View {
  box: Rect;
  buttons: { rect: Rect; action: (typeof actions)[number] }[];
  lines: string[];
  offset: number;
  maxScroll: number;
  constructor(summary: string, area: Rect, scroll: number, canResume: boolean) {
    const width = Math.min(72, Math.max(0, area.w - 2));
    const room = Math.max(1, width - 6);
    const lines = wrap(summary.replace(/[\x00-\x09\x0b-\x1f\x7f-\x9f]/g, " "), room);
    let x = 0,
      row = 0;
    const available = canResume ? actions : actions.filter(action => action.choice !== "continue");
    this.buttons = available.map(action => {
      const w = Math.min(room, displayWidth(action.key + action.label) + 4);
      if (x && x + w > room) {
        row++;
        x = 0;
      }
      const rect = new Rect(x, row, w, 1);
      x += w + 2;
      return { rect, action };
    });
    const height = Math.min(Math.max(0, area.h - 2), lines.length + row + 6);
    this.box = new Rect(
      area.x + Math.floor((area.w - width) / 2),
      area.y + Math.floor((area.h - height) / 2),
      width,
      height,
    );
    const visible = Math.max(0, height - row - 6);
    this.maxScroll = Math.max(0, lines.length - visible);
    this.offset = Math.min(this.maxScroll, Math.max(0, scroll));
    this.lines = lines.slice(this.offset, this.offset + visible);
    for (const { rect } of this.buttons) {
      rect.x += this.box.x + 3;
      rect.y += this.box.y + height - 2 - row;
    }
  }
  hit(x: number, y: number): Choice | null {
    return this.box.contains(x, y) ? (this.buttons.find(b => b.rect.contains(x, y))?.action.choice ?? null) : null;
  }
  draw(w: Writer, pointer: { x: number; y: number } | null) {
    const b = this.box;
    if (b.w < 8 || b.h < 5) return;
    drawBox(w, b);
    const line = (row: number, value: string, style: Style) =>
      w.write(w.cup(b.y + row + 1, b.x + 4) + style.sgr() + ellipsis(value, b.w - 6));
    const panel = new Style({ fg: "text", bg: "surface" });
    line(1, "Conversation handoff", new Style({ fg: "strong", bg: "surface", bold: true }));
    this.lines.forEach((value, i) => line(i + 3, value, panel));
    if (this.maxScroll && this.lines.length)
      line(3 + this.lines.length, "↑↓ Scroll", new Style({ fg: "muted", bg: "surface" }));
    for (const { rect, action } of this.buttons) {
      if (rect.y <= b.y || rect.y >= b.y + b.h - 1) continue;
      const hover = !!pointer && rect.contains(pointer.x, pointer.y);
      const style = new Style({
        fg: hover || action.choice === "dismiss" ? "strong" : "text",
        bg: hover ? "selected" : "surface",
        bold: hover || action.choice === "dismiss",
      });
      const cap = " " + action.key + " ";
      w.write(
        w.cup(rect.y + 1, rect.x + 1) +
          keycap +
          ellipsis(cap, rect.w) +
          style.sgr() +
          ellipsis(" " + action.label, Math.max(0, rect.w - displayWidth(cap))),
      );
    }
    w.write("\x1b[0m\x1b[?25l");
  }
}
