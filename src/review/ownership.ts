//! Resolve team ownership from checkout rules, including paths added or deleted in a diff.
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import type { Change } from "./git";

interface Team {
  team: string;
  workspace: string;
}
async function settings(): Promise<Team | null> {
  try {
    const dir = process.env.XDG_CONFIG_HOME || join(homedir(), ".config");
    const value = JSON.parse(await readFile(join(dir, "corgi", "review-team.json"), "utf8"));
    if (typeof value.team === "string" && typeof value.workspace === "string")
      return { team: value.team.toLowerCase(), workspace: value.workspace };
  } catch {
    // No team configured.
  }
  return null;
}
const configured = settings();

interface Rule {
  include: Bun.Glob[];
  exclude: Bun.Glob[];
  mine: boolean;
  append: boolean;
}
function scopes(text: string, dir: string, team: string): Rule[] {
  const config = Bun.TOML.parse(text) as { scopes?: { paths?: string[]; reviewers?: string[]; ownership?: string }[] };
  return (config.scopes ?? []).map(scope => {
    const rule: Rule = {
      include: [],
      exclude: [],
      mine: !!scope.reviewers?.some(name => name.toLowerCase() === team),
      append: scope.ownership === "append",
    };
    for (const pattern of scope.paths ?? []) {
      const path = pattern.replace(/^!/, "");
      const glob = new Bun.Glob(path.startsWith("/") ? path.slice(1) : dir + path);
      (pattern.startsWith("!") ? rule.exclude : rule.include).push(glob);
    }
    return rule;
  });
}

function owners(text: string, team: string): Rule[] {
  const rules: Rule[] = [];
  for (const line of text.split("\n")) {
    const [pattern, ...names] = line.split("#")[0].trim().split(/\s+/);
    if (!pattern || pattern.startsWith("!")) continue;
    const path = (pattern.includes("/") ? "" : "**/") + pattern.replace(/^\/|\/$/g, "");
    rules.push({
      include: [new Bun.Glob(path), new Bun.Glob(path + "/**")],
      exclude: [],
      mine: names.some(name => name.toLowerCase() === team),
      append: false,
    });
  }
  return rules;
}

function directories(path: string): string[] {
  if (path.startsWith("/") || path.split("/").includes("..")) return [];
  const dirs = [""];
  for (let i = path.indexOf("/"); i >= 0; i = path.indexOf("/", i + 1)) dirs.push(path.slice(0, i + 1));
  return dirs;
}

export async function mark(root: string, changes: Change[], config?: Team): Promise<void> {
  const settings = config ?? (await configured);
  if (!settings || !changes.length) return;
  const team = settings.team.toLowerCase();
  const read = (name: string) => readFile(join(root, name), "utf8").catch(() => null);
  try {
    const base = await read("CODEREVIEW.toml");
    const rules = new Map<string, Rule[]>();
    if (base !== null) {
      rules.set("", scopes(base, "", team));
      const dirs = new Set(changes.flatMap(ch => directories(ch.path)));
      dirs.delete("");
      await Promise.all(
        [...dirs].map(async dir => {
          const text = await read(dir + "CODEREVIEW.toml");
          if (text) rules.set(dir, scopes(text, dir, team));
        }),
      );
    } else {
      const text = (await read(".github/CODEOWNERS")) ?? (await read("CODEOWNERS")) ?? (await read("docs/CODEOWNERS"));
      if (!text) return;
      rules.set("", owners(text, team));
    }
    for (const change of changes) {
      let mine = false,
        appended = false;
      for (const dir of directories(change.path)) {
        for (const rule of rules.get(dir) ?? []) {
          if (!rule.include.some(g => g.match(change.path)) || rule.exclude.some(g => g.match(change.path))) continue;
          if (rule.append) appended ||= rule.mine;
          else mine = rule.mine;
        }
      }
      change.mine = mine || appended;
    }
  } catch {
    // Invalid ownership rules must not prevent opening a diff.
  }
}

export async function markPR(repo: string, changes: Change[]): Promise<void> {
  const config = await configured;
  const [org, name] = repo.split("/");
  if (!config || !config.team.startsWith("@" + org.toLowerCase() + "/") || !/^[\w-][\w.-]*$/.test(name)) return;
  await mark(join(config.workspace, name), changes, config);
}
