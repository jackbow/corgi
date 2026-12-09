import type { Action } from "./action";
import * as bindings from "./bindings";
import { Style } from "./palette";
import { displayWidth, ellipsis, Writer } from "./text";

const tools = [
  ["automations", "Automations"],
  ["pull-request-toggle", "PR viewer"],
  ["conversation-prs", "PR overview"],
  ["review", "Diff viewer"],
  ["find-conversation", "Convo search"],
  ["new", "Launcher"],
  ["setup", "Settings"],
] as const;
export type Target = (typeof tools)[number][0] | "more";
export interface Item {
  target: Target;
  label: string;
  key: string;
  x: number;
  end: number;
}
export function items(width: number, start: number, source: bindings.Source): Item[] {
  const result: Item[] = [];
  let x = 0;
  for (let i = start; i < tools.length; i++) {
    const [target, name] = tools[i];
    const binding = bindings.first(source, { name: target } satisfies Action, false);
    const key = binding
      ? bindings.format(binding).replace("Cmd+", "⌘").replace("Ctrl+", "⌃").replace("Shift+", "⇧").replace("Opt+", "⌥")
      : "";
    const reserve = i < tools.length - 1 || start > 0 ? 3 : 0;
    const room = width - x - reserve;
    if (room < displayWidth(name + key) + 3 && result.length) break;
    if (room <= 2 + displayWidth(key)) break;
    const label = ellipsis(name, room - displayWidth(key) - 3);
    const end = x + displayWidth(label + key) + 3;
    result.push({ target, label, key, x, end });
    x = end;
  }
  if ((start || result.length < tools.length) && width >= 3)
    result.push({ target: "more", label: "›", key: "", x: width - 3, end: width });
  return result;
}
export function nextPage(page: Item[]): number {
  const last = page.filter(i => i.target !== "more").at(-1);
  return last ? (tools.findIndex(([target]) => target === last.target) + 1) % tools.length : 0;
}
export function at(page: Item[], x: number) {
  return page.find(item => x >= item.x && x < item.end)?.target ?? null;
}
export function draw(w: Writer, page: Item[], width: number, y: number, hover: number | null) {
  const style = (fg: "strong" | "faint" | "accent", hot = false) =>
    new Style({ fg, bg: hot ? "selected" : "surface" }).sgr();
  w.write("\x1b7" + w.cup(y + 1, 1) + style("faint") + " ".repeat(width));
  for (const item of page) {
    const hot = hover !== null && at(page, hover) === item.target;
    w.write(
      w.cup(y + 1, item.x + 1) +
        style(hot ? "accent" : "strong", hot) +
        " " +
        item.label +
        " " +
        style("faint", hot) +
        item.key,
    );
  }
  w.write("\x1b[0m\x1b8");
}
