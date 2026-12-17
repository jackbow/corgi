import { expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as ownership from "./ownership";
import * as remote from "./remote";

async function matches(configs: Record<string, string>, paths: string[]) {
  const root = await mkdtemp(join(tmpdir(), "corgi-owners-"));
  try {
    for (const [file, text] of Object.entries(configs)) {
      await mkdir(join(root, file, ".."), { recursive: true });
      await writeFile(join(root, file), text);
    }
    const changes = remote
      .files(paths.map(p => `diff --git a/${p} b/${p}\n@@ -1 +1 @@\n-old\n+new\n`).join(""))
      .map(f => f.change);
    await ownership.mark(root, changes, { team: "@Example/core", workspace: root });
    return changes.filter(ch => ch.mine).map(ch => ch.path);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}
test("nested review scopes override defaults and respect exclusions, shared owners and append rules", async () => {
  expect(
    await matches(
      {
        "CODEREVIEW.toml": `
[[scopes]]
ownership = "append"
paths = ["src/shared.ts"]
reviewers = ["@example/core"]
[[scopes]]
paths = ["**/*"]
reviewers = ["@example/other"]
`,
        "src/CODEREVIEW.toml": `
[[scopes]]
paths = ["lib/**/*", "!lib/excluded.ts"]
reviewers = ["@Example/core", "@Example/other"]
[[scopes]]
paths = ["lib/generated/**/*"]
reviewers = []
`,
      },
      ["src/lib/new.ts", "src/lib/excluded.ts", "src/lib/generated/out.ts", "src/shared.ts", "other.ts"],
    ),
  ).toEqual(["src/lib/new.ts", "src/shared.ts"]);
});
test("CODEOWNERS matches directory boundaries and later overrides", async () => {
  expect(
    await matches({ ".github/CODEOWNERS": "/src/lib @EXAMPLE/core\n/src/lib/public/ @example/other\n" }, [
      "src/lib/file.ts",
      "src/library/file.ts",
      "src/lib/public/file.ts",
    ]),
  ).toEqual(["src/lib/file.ts"]);
  expect(await matches({ "CODEREVIEW.toml": "[bad" }, ["a.ts"])).toEqual([]);
});
