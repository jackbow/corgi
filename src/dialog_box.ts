import type { Rect } from "./layout";
import { Style } from "./palette";
import type { Writer } from "./text";

export function drawBox(w: Writer, box: Rect) {
  if (box.w < 2 || box.h < 2) return;
  const panel = new Style({ fg: "text", bg: "surface" }).sgr();
  const border = new Style({ fg: "line", bg: "surface" }).sgr();
  for (let row = 0; row < box.h; row++) {
    w.write(`\x1b[${box.y + row + 1};${box.x + 1}H${border}`);
    if (row === 0 || row + 1 === box.h) {
      w.write(row === 0 ? "╭" : "╰");
      w.write("─".repeat(box.w - 2));
      w.write(row === 0 ? "╮" : "╯");
    } else {
      w.write("│" + panel);
      w.splat(" ", box.w - 2);
      w.write(border + "│");
    }
  }
}
