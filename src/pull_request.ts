//! GitHub reads and mutations use the user's gh login; no checkout is changed.
import { createHash } from "node:crypto";
import { mkdir, readFile, readdir, rename, rm, stat, utimes, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import * as subprocess from "./subprocess";
import { parse, type Ref } from "./pull_request_ref";
export { parse, type Ref } from "./pull_request_ref";

export const stale_ms = 60_000;
export const cache_size = 100;
export function stale(snapshot: Snapshot, now = Date.now()): boolean {
  return snapshot.state !== "MERGED" && (now < snapshot.fetched || now - snapshot.fetched >= stale_ms);
}
export type CheckState = "pending" | "failed" | "passed";
const sections = ["discussion", "checks", "stack"] as const;
export type Section = (typeof sections)[number];
export interface Check {
  title: string;
  state: CheckState;
  id?: string;
  summary?: string;
}
export interface Comment {
  author: string;
  body: string;
  at: string;
  path: string;
  url?: string;
  diffHunk?: string;
}
export interface Thread {
  id: string;
  resolved: boolean;
  path: string;
  comments: Comment[];
  line?: number;
  startLine?: number;
  side?: "LEFT" | "RIGHT";
  outdated?: boolean;
}
export interface Review {
  author: string;
  state: string;
}
export interface StackEntry extends Ref {
  title: string;
  headBranch: string;
  baseBranch: string;
  state: "OPEN" | "CLOSED" | "MERGED";
  draft: boolean;
}
export interface Snapshot {
  ref: Ref;
  title: string;
  author?: string;
  body: string;
  state: "OPEN" | "CLOSED" | "MERGED";
  draft: boolean;
  mergeable: string;
  mergeState: string;
  decision: string;
  autoMerge: boolean;
  head: string;
  base: string;
  headBranch: string;
  baseBranch: string;
  viewerReview?: Review;
  reviewers: string[];
  reviews: Review[];
  labels: string[];
  comments: Comment[];
  threads: Thread[];
  checks: Check[];
  stack: StackEntry[];
  fetched: number;
  discussionVersion?: number;
  statusFetched?: number;
  unresolved?: number;
  checkSummary?: CheckState | "none";
  loaded?: Section[];
  createdAt?: string;
  updatedAt?: string;
}
export function loaded(snapshot: Snapshot, section: Section): boolean {
  return snapshot.loaded
    ? snapshot.loaded.includes(section)
    : section !== "discussion" || snapshot.discussionVersion === 1;
}
export function orderedStack(snapshot: Snapshot): StackEntry[] {
  const current: StackEntry = {
    ...snapshot.ref,
    title: snapshot.title,
    headBranch: snapshot.headBranch,
    baseBranch: snapshot.baseBranch,
    state: snapshot.state,
    draft: snapshot.draft,
  };
  const nodes = [current, ...snapshot.stack],
    seen = new Set<string>(),
    result: StackEntry[] = [];
  const visit = (node: StackEntry) => {
    if (seen.has(node.url)) return;
    seen.add(node.url);
    result.push(node);
    for (const child of nodes
      .filter(p => p.url !== node.url && p.baseBranch === node.headBranch)
      .sort((a, b) => a.number - b.number))
      visit(child);
  };
  for (const root of nodes
    .filter(p => !nodes.some(parent => parent.url !== p.url && parent.headBranch === p.baseBranch))
    .sort((a, b) => a.number - b.number))
    visit(root);
  for (const node of nodes) visit(node);
  return result;
}
export function conflictPrompt(snapshot: Snapshot): string {
  return `Resolve merge conflicts for ${snapshot.ref.url} and push the fix to that PR.
Target repository: ${snapshot.ref.repo}; PR head: ${snapshot.head}; head branch: ${snapshot.headBranch}; base branch: ${snapshot.baseBranch}.
Verify the current repository matches the PR before changing anything. If a suitable local checkout cannot be found, stop and ask for its location.
Create an isolated git worktree on a new jb/ branch from the live PR head. Leave existing checkouts and uncommitted work untouched.
Re-fetch the live PR head and its actual base branch; merge that base into the PR head and resolve conflicts carefully. Preserve stacked PR dependencies; do not merge main instead of a stacked base, rebase the stack, or merge the PR itself.
Follow the repository's instructions and run focused tests. Commit the resolution with the trailer Co-authored-by: Codex <codex@openai.com>.
Push HEAD to the PR's original head branch using a normal push, never a force push. Re-fetch PR status to verify the push and report remaining conflicts, checks, and the worktree path. Do not post GitHub comments or mark the PR ready.`;
}
export type Method = "squash" | "merge" | "rebase";
export type Mutation =
  | { kind: "merge" | "enable-auto"; method: Method }
  | { kind: "disable-auto" }
  | { kind: "comment"; body: string; thread?: string }
  | { kind: "approve" }
  | { kind: "ready" }
  | { kind: "retry"; check?: string };
export type Run = (args: string[], quit?: subprocess.Quit) => Promise<string>;
export const run: Run = async (args, quit) => {
  const result = await subprocess.run(["gh", ...args, ...(args[0] === "api" ? ["--hostname", "github.com"] : [])], {
    timeout_ms: 30_000,
    quit,
    max_output: 16 * 1024 * 1024,
    stderr: true,
    env: { ...process.env, GH_PROMPT_DISABLED: "1", GH_PAGER: "cat" },
  });
  if (!result.ok()) throw new Error(result.stderr.toString().trim() || "GitHub request failed (is gh signed in?)");
  return result.stdout.toString();
};
const object = (v: unknown): Record<string, unknown> =>
  v !== null && typeof v === "object" ? (v as Record<string, unknown>) : {};
const string = (v: unknown): string => (typeof v === "string" ? v : "");
const array = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const login = (v: unknown): string => string(object(v).login) || "deleted user";
const comment = (v: unknown): Comment => {
  const c = object(v);
  return {
    author: login(c.user),
    body: string(c.body),
    at: string(c.created_at) || string(c.submitted_at),
    path: string(c.path),
    ...(typeof c.html_url === "string" ? { url: c.html_url } : {}),
  };
};
export function checkState(status: unknown, conclusion: unknown): CheckState {
  if (status !== "completed") return "pending";
  return ["success", "neutral", "skipped"].includes(string(conclusion)) ? "passed" : "failed";
}
const fields =
  "title,author,body,state,isDraft,mergeable,mergeStateStatus,reviewDecision,autoMergeRequest,headRefOid,baseRefOid,headRefName,baseRefName,reviewRequests,labels,createdAt,updatedAt";

const identifier = (value: unknown): string | undefined =>
  typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? String(value) : undefined;
function actionJob(value: unknown, repo: string): string | undefined {
  const check = object(value);
  if (object(check.app).slug !== "github-actions") return undefined;
  try {
    const url = new URL(string(check.details_url));
    const prefix = "/" + repo.toLowerCase() + "/actions/runs/";
    if (url.origin !== "https://github.com" || !url.pathname.toLowerCase().startsWith(prefix)) return undefined;
    return /^\d+\/job\/([1-9]\d*)$/.exec(url.pathname.slice(prefix.length))?.[1];
  } catch {
    return undefined;
  }
}
const threadComments =
  "comments(first:100, after:$commentAfter) { nodes { author { login } body createdAt url diffHunk } pageInfo { hasNextPage endCursor } }";
const threadFields =
  "id isResolved path line originalLine startLine originalStartLine diffSide isOutdated " + threadComments;
export class Client {
  private quit = new subprocess.Quit();
  constructor(private runner: Run = run) {}
  execute(args: string[]): Promise<string> {
    if (this.quit.aborted) return Promise.reject(Error("Cancelled"));
    return this.runner(args, this.quit);
  }
  close(): void {
    this.quit.signal();
  }
  async revisions(ref: Ref): Promise<{ head: string; base: string }> {
    const meta = object(JSON.parse(await this.execute(["pr", "view", ref.url, "--json", "headRefOid,baseRefOid"]))),
      head = string(meta.headRefOid),
      base = string(meta.baseRefOid);
    if (![head, base].every(sha => /^[a-f0-9]{40,64}$/i.test(sha)))
      throw new Error("GitHub returned an invalid PR revision");
    return { head, base };
  }
  private async pages(endpoint: string): Promise<unknown[]> {
    const separator = endpoint.includes("?") ? "&" : "?";
    const raw: unknown = JSON.parse(
      await this.execute(["api", "--paginate", "--slurp", `${endpoint}${separator}per_page=100`]),
    );
    return array(raw).flatMap(array);
  }
  private async graphql(query: string, variables: Record<string, string | number>): Promise<Record<string, unknown>> {
    const response = object(
      JSON.parse(
        await this.execute([
          "api",
          "graphql",
          "-f",
          "query=" + query,
          ...Object.entries(variables).flatMap(([key, value]) => [
            typeof value === "number" ? "-F" : "-f",
            key + "=" + value,
          ]),
        ]),
      ),
    );
    if (array(response.errors).length)
      throw new Error(
        array(response.errors)
          .map(error => string(object(error).message))
          .join("; "),
      );
    return object(response.data);
  }
  private async threads(ref: Ref): Promise<Thread[]> {
    const [owner, name] = ref.repo.split("/");
    const result: Thread[] = [];
    let after = "";
    do {
      const data = await this.graphql(
        "query($owner:String!,$name:String!,$number:Int!,$after:String,$commentAfter:String) { repository(owner:$owner,name:$name) { pullRequest(number:$number) { reviewThreads(first:100,after:$after) { nodes { " +
          threadFields +
          " } pageInfo { hasNextPage endCursor } } } } }",
        { owner, name, number: ref.number, ...(after ? { after } : {}) },
      );
      const connection = object(object(object(data.repository).pullRequest).reviewThreads);
      if (!Array.isArray(connection.nodes)) throw new Error("GitHub did not return review threads");
      for (const value of connection.nodes) {
        const node = object(value),
          id = string(node.id),
          path = string(node.path);
        const comments: Comment[] = [];
        let page = object(node.comments);
        for (;;) {
          comments.push(
            ...array(page.nodes).map(value => {
              const c = object(value);
              return {
                author: login(c.author),
                body: string(c.body),
                at: string(c.createdAt),
                path,
                ...(typeof c.url === "string" ? { url: c.url } : {}),
                ...(typeof c.diffHunk === "string" ? { diffHunk: c.diffHunk } : {}),
              };
            }),
          );
          const info = object(page.pageInfo);
          if (!info.hasNextPage) break;
          const commentAfter = string(info.endCursor);
          if (!commentAfter) throw new Error("GitHub returned an invalid comments cursor");
          const next = await this.graphql(
            "query($id:ID!,$commentAfter:String) { node(id:$id) { ... on PullRequestReviewThread { " +
              threadComments +
              " } } }",
            { id, commentAfter },
          );
          page = object(object(next.node).comments);
        }
        const line = node.line ?? node.originalLine,
          startLine = node.startLine ?? node.originalStartLine;
        result.push({
          id,
          path,
          resolved: node.isResolved === true,
          comments,
          ...(typeof line === "number" ? { line } : {}),
          ...(typeof startLine === "number" ? { startLine } : {}),
          ...(node.diffSide === "LEFT" || node.diffSide === "RIGHT" ? { side: node.diffSide } : {}),
          ...(typeof node.isOutdated === "boolean" ? { outdated: node.isOutdated } : {}),
        });
      }
      const info = object(connection.pageInfo);
      after = info.hasNextPage ? string(info.endCursor) : "";
      if (info.hasNextPage && !after) throw new Error("GitHub returned an invalid threads cursor");
    } while (after);
    return result;
  }
  private async stack(current: StackEntry): Promise<StackEntry[]> {
    const entries = new Map<string, StackEntry>([[current.url, current]]);
    const queries = new Map<string, Promise<unknown[]>>();
    const query = (filter: string) => {
      let pending = queries.get(filter);
      if (!pending) {
        pending = this.pages(`repos/${current.repo}/pulls?${filter}`);
        queries.set(filter, pending);
      }
      return pending;
    };
    const entry = (value: unknown): StackEntry | null => {
      const p = object(value),
        ref = parse(string(p.html_url)),
        head = object(p.head),
        base = object(p.base);
      if (
        !ref ||
        string(object(head.repo).full_name) !== current.repo ||
        string(object(base.repo).full_name) !== current.repo
      )
        return null;
      const headBranch = string(head.ref),
        baseBranch = string(base.ref);
      if (!headBranch || !baseBranch || headBranch === baseBranch) return null;
      return {
        ...ref,
        title: string(p.title),
        headBranch,
        baseBranch,
        draft: p.draft === true,
        state: p.merged_at ? "MERGED" : p.state === "open" ? "OPEN" : "CLOSED",
      };
    };
    let queue = [current];
    while (queue.length) {
      const related = await Promise.all(
        queue.map(async node => {
          const [parents, children] = await Promise.all([
            query("state=all&head=" + encodeURIComponent(current.repo.split("/")[0] + ":" + node.baseBranch)),
            query("state=open&base=" + encodeURIComponent(node.headBranch)),
          ]);
          const candidates = parents
            .map(entry)
            .filter((p): p is StackEntry => p !== null && p.headBranch === node.baseBranch && p.state !== "CLOSED");
          // A reused branch can have historical PRs; prefer its open PR, then the latest merged one.
          candidates.sort((a, b) => Number(b.state === "OPEN") - Number(a.state === "OPEN") || b.number - a.number);
          return [
            ...candidates.slice(0, 1),
            ...children
              .map(entry)
              .filter((p): p is StackEntry => p !== null && p.baseBranch === node.headBranch && p.state === "OPEN"),
          ];
        }),
      );
      queue = [];
      for (const node of related.flat())
        if (!entries.has(node.url)) {
          entries.set(node.url, node);
          queue.push(node);
        }
    }
    return [...entries.values()].filter(p => p.url !== current.url);
  }
  async fetch(ref: Ref): Promise<Snapshot> {
    const meta = object(JSON.parse(await this.execute(["pr", "view", ref.url, "--json", fields])));
    const state = meta.state;
    if (state !== "OPEN" && state !== "CLOSED" && state !== "MERGED")
      throw new Error("GitHub returned an invalid PR state");
    const head = string(meta.headRefOid),
      base = string(meta.baseRefOid);
    if (![head, base].every(sha => /^[a-f0-9]{40,64}$/i.test(sha)))
      throw new Error("GitHub returned an invalid PR revision");
    return {
      ref,
      title: string(meta.title),
      author: string(object(meta.author).login),
      body: string(meta.body),
      state,
      draft: meta.isDraft === true,
      mergeable: string(meta.mergeable),
      mergeState: string(meta.mergeStateStatus),
      decision: string(meta.reviewDecision),
      autoMerge: meta.autoMergeRequest != null,
      head,
      base: string(meta.baseRefOid),
      headBranch: string(meta.headRefName),
      baseBranch: string(meta.baseRefName),
      reviewers: array(meta.reviewRequests)
        .map(value => {
          const r = object(value);
          return string(r.login) || string(r.slug) || string(r.name);
        })
        .filter(Boolean),
      labels: array(meta.labels).map(value => string(object(value).name)),
      reviews: [],
      comments: [],
      threads: [],
      checks: [],
      stack: [],
      loaded: [],
      createdAt: string(meta.createdAt),
      updatedAt: string(meta.updatedAt),
      fetched: Date.now(),
    };
  }
  async section(snapshot: Snapshot, section: Section): Promise<Snapshot> {
    const ref = snapshot.ref;
    let details: Partial<Snapshot>;
    switch (section) {
      case "checks":
        details = { checks: await this.checks(ref, snapshot.head) };
        break;
      case "stack":
        details = {
          stack: await this.stack({
            ...ref,
            title: snapshot.title,
            headBranch: snapshot.headBranch,
            baseBranch: snapshot.baseBranch,
            state: snapshot.state,
            draft: snapshot.draft,
          }),
        };
        break;
      case "discussion": {
        const [discussion, threads, reviews] = await Promise.all([
          this.pages(`repos/${ref.repo}/issues/${ref.number}/comments`),
          this.threads(ref),
          this.pages(`repos/${ref.repo}/pulls/${ref.number}/reviews`),
        ]);
        const latest = new Map<string, Review>();
        for (const value of reviews) {
          const r = object(value),
            state = string(r.state);
          if (state !== "COMMENTED" && state !== "PENDING") latest.set(login(r.user), { author: login(r.user), state });
        }
        details = {
          reviews: [...latest.values()],
          comments: [
            ...discussion.map(comment),
            ...reviews.filter(value => string(object(value).body)).map(comment),
          ].sort((a, b) => b.at.localeCompare(a.at)),
          threads,
          unresolved: threads.filter(t => !t.resolved).length,
          discussionVersion: 1,
        };
        break;
      }
    }
    return {
      ...snapshot,
      ...details,
      loaded: sections.filter(s => s === section || loaded(snapshot, s)),
    };
  }
  private async checks(ref: Ref, head: string): Promise<Check[]> {
    const endpoint = `repos/${ref.repo}`;
    const [runs, statuses] = await Promise.all([
      this.execute([
        "api",
        "--paginate",
        "--slurp",
        `${endpoint}/commits/${head}/check-runs?per_page=100&filter=latest`,
      ]).then(raw => array(JSON.parse(raw)).flatMap(page => array(object(page).check_runs))),
      this.pages(`${endpoint}/commits/${head}/statuses`),
    ]);
    const latestStatuses = new Map<string, Check>();
    for (const value of statuses) {
      const s = object(value),
        title = string(s.context),
        state = string(s.state);
      if (!latestStatuses.has(title))
        latestStatuses.set(title, {
          title,
          ...(/^pullapprove/i.test(title) ? { summary: string(s.description) } : {}),
          state: state === "success" ? "passed" : state === "pending" || state === "expected" ? "pending" : "failed",
        });
    }
    return [
      ...runs.map(value => {
        const c = object(value);
        return {
          title: string(c.name),
          state: checkState(c.status, c.conclusion),
          ...(identifier(c.id) ? { id: identifier(c.id) } : {}),
        };
      }),
      ...latestStatuses.values(),
    ];
  }
  async status(snapshot: Snapshot, refresh = true): Promise<Snapshot> {
    const fresh = refresh ? await this.fetch(snapshot.ref) : snapshot;
    const ref = fresh.ref,
      [owner, name] = ref.repo.split("/");
    let after = "",
      unresolved = 0,
      viewerReview: Review | undefined,
      checkSummary: Snapshot["checkSummary"];
    do {
      const data = await this.graphql(
        "query($owner:String!,$name:String!,$number:Int!,$after:String) { viewer { login } repository(owner:$owner,name:$name) { pullRequest(number:$number) { headRefOid viewerLatestReview { state } latestOpinionatedReviews(first:100) { nodes { viewerDidAuthor state } } commits(last:1) { nodes { commit { statusCheckRollup { state } } } } reviewThreads(first:100,after:$after) { nodes { isResolved } pageInfo { hasNextPage endCursor } } } } }",
        { owner, name, number: ref.number, ...(after ? { after } : {}) },
      );
      const pr = object(object(data.repository).pullRequest);
      if (pr.headRefOid !== fresh.head) throw Error("PR changed while loading readiness; refresh to retry");
      const author = string(object(data.viewer).login);
      // A later comment does not revoke an approval.
      const opinion = array(object(pr.latestOpinionatedReviews).nodes).find(r => object(r).viewerDidAuthor === true);
      if (author)
        viewerReview = { author, state: string(object(opinion).state) || string(object(pr.viewerLatestReview).state) };
      const rollup = object(object(object(array(object(pr.commits).nodes)[0]).commit).statusCheckRollup);
      switch (rollup.state) {
        case "SUCCESS":
          checkSummary = "passed";
          break;
        case "FAILURE":
        case "ERROR":
          checkSummary = "failed";
          break;
        case "PENDING":
        case "EXPECTED":
          checkSummary = "pending";
          break;
        default:
          checkSummary = "none";
      }
      const connection = object(pr.reviewThreads);
      if (!Array.isArray(connection.nodes)) throw Error("GitHub did not return review threads");
      unresolved += connection.nodes.filter(t => object(t).isResolved !== true).length;
      const info = object(connection.pageInfo);
      after = info.hasNextPage ? string(info.endCursor) : "";
      if (info.hasNextPage && !after) throw Error("GitHub returned an invalid threads cursor");
    } while (after);
    return { ...fresh, viewerReview, checkSummary, unresolved, statusFetched: Date.now() };
  }
  diff(snapshot: Snapshot): Promise<string> {
    return this.execute([
      "api",
      `repos/${snapshot.ref.repo}/compare/${snapshot.base}...${snapshot.head}`,
      "-H",
      "Accept: application/vnd.github.diff",
    ]);
  }
  async content(snapshot: Snapshot, path: string, base = false): Promise<string> {
    const encoded = path.split("/").map(encodeURIComponent).join("/");
    const ref = base
      ? (
          await this.execute([
            "api",
            `repos/${snapshot.ref.repo}/compare/${snapshot.base}...${snapshot.head}`,
            "--jq",
            ".merge_base_commit.sha",
          ])
        ).trim()
      : snapshot.head;
    if (!/^[a-f0-9]{40,64}$/i.test(ref)) throw Error("GitHub returned an invalid file revision");
    return this.execute([
      "api",
      `repos/${snapshot.ref.repo}/contents/${encoded}?ref=${ref}`,
      "-H",
      "Accept: application/vnd.github.raw+json",
    ]);
  }
  async mutate(snapshot: Snapshot, mutation: Mutation): Promise<void> {
    if (mutation.kind === "comment") {
      if (!mutation.body.trim()) throw new Error("Write a comment first");
      if (mutation.thread !== undefined) {
        if (!snapshot.threads.some(thread => thread.id === mutation.thread))
          throw new Error("Thread is no longer in this PR view");
        await this.graphql(
          "mutation($thread:ID!,$body:String!) { addPullRequestReviewThreadReply(input:{pullRequestReviewThreadId:$thread,body:$body}) { comment { id } } }",
          { thread: mutation.thread, body: mutation.body },
        );
      } else
        await this.execute([
          "api",
          "--method",
          "POST",
          `repos/${snapshot.ref.repo}/issues/${snapshot.ref.number}/comments`,
          "-f",
          "body=" + mutation.body,
        ]);
      return;
    }
    if (mutation.kind === "retry") {
      const checks = snapshot.checks.filter(
        check => check.state === "failed" && check.id && (mutation.check === undefined || check.id === mutation.check),
      );
      if (!checks.length) throw new Error("No retryable failed checks in this view");
      const endpoint = `repos/${snapshot.ref.repo}`;
      const current = object(JSON.parse(await this.execute(["api", `${endpoint}/pulls/${snapshot.ref.number}`])));
      if (string(object(current.head).sha) !== snapshot.head)
        throw new Error("The PR changed; refresh before retrying checks");
      for (const check of checks) {
        const current = object(JSON.parse(await this.execute(["api", `${endpoint}/check-runs/${check.id}`])));
        if (string(current.head_sha) !== snapshot.head || checkState(current.status, current.conclusion) !== "failed")
          throw new Error("The check changed; refresh before retrying it");
        const job = actionJob(current, snapshot.ref.repo);
        // The Actions job endpoint targets this job rather than the entire workflow.
        await this.execute([
          "api",
          "--method",
          "POST",
          job ? `${endpoint}/actions/jobs/${job}/rerun` : `${endpoint}/check-runs/${check.id}/rerequest`,
        ]);
      }
      return;
    }
    if (mutation.kind === "approve") {
      if (snapshot.state !== "OPEN" || snapshot.draft) throw new Error("Only open, ready PRs can be approved");
      const endpoint = `repos/${snapshot.ref.repo}/pulls/${snapshot.ref.number}`;
      const current = object(JSON.parse(await this.execute(["api", endpoint])));
      if (current.state !== "open" || current.draft || object(current.head).sha !== snapshot.head)
        throw new Error("The PR changed; refresh before approving");
      await this.execute([
        "api",
        "--method",
        "POST",
        endpoint + "/reviews",
        "-f",
        "event=APPROVE",
        "-f",
        "commit_id=" + snapshot.head,
      ]);
      return;
    }
    if (mutation.kind === "ready") {
      if (snapshot.state !== "OPEN" || !snapshot.draft) throw new Error("Only open drafts can be marked ready");
      await this.execute(["pr", "ready", snapshot.ref.url]);
      return;
    }
    if (snapshot.state !== "OPEN" || (snapshot.draft && mutation.kind !== "disable-auto"))
      throw new Error("Only open, ready PRs can be merged");
    // Always bind mutations to the displayed head; never silently merge newer code.
    await this.execute([
      "pr",
      "merge",
      snapshot.ref.url,
      "--match-head-commit",
      snapshot.head,
      ...(mutation.kind === "disable-auto" ? ["--disable-auto"] : [`--${mutation.method}`, "--auto"]),
    ]);
  }
}

const cacheWrites = new Map<string, Promise<void>>();
let lastAccess = 0;
export class Cache {
  private closed = false;
  private memory = new Map<string, Snapshot>();
  private flights = new Map<string, Promise<Snapshot>>();
  private details = new Map<string, Promise<Snapshot>>();
  private patches = new Map<string, string>();
  private patchFlights = new Map<string, Promise<string>>();
  private wanted = new Map<string, Ref>();
  private prefetched = new Set<string>();
  private prefetching = 0;
  constructor(
    readonly client = new Client(),
    readonly directory = join(process.env.XDG_CACHE_HOME || join(homedir(), ".cache"), "corgi", "pull-requests"),
  ) {}
  close(): void {
    this.closed = true;
    this.wanted.clear();
    this.client.close();
  }
  private file(ref: Ref): string {
    return join(this.directory, createHash("sha256").update(ref.url).digest("hex") + ".json");
  }
  async get(ref: Ref): Promise<Snapshot> {
    const cached = await this.cached(ref);
    return cached && !stale(cached) ? cached : this.refresh(ref);
  }
  prefetch(refs: Ref[]): void {
    if (this.closed) return;
    for (const ref of refs.slice(0, cache_size)) {
      if (this.prefetched.has(ref.url)) continue;
      this.prefetched.add(ref.url);
      while (this.prefetched.size > cache_size) this.prefetched.delete(this.prefetched.values().next().value!);
      this.wanted.set(ref.url, ref);
      if (this.wanted.size > cache_size) this.wanted.delete(this.wanted.keys().next().value!);
    }
    while (this.prefetching < 2 && this.wanted.size) {
      const ref = this.wanted.values().next().value!;
      this.wanted.delete(ref.url);
      this.prefetching++;
      void this.get(ref)
        .catch(() => {})
        .finally(() => {
          this.prefetching--;
          this.prefetch([]);
        });
    }
  }
  section(snapshot: Snapshot, section: Section): Promise<Snapshot> {
    const current = this.memory.get(snapshot.ref.url) ?? snapshot;
    if (loaded(current, section)) return Promise.resolve(current);
    const key = `${current.ref.url}:${current.fetched}:${current.head}:${current.base}:${section}`;
    const pending = this.details.get(key);
    if (pending) return pending;
    const flight = this.client
      .section(current, section)
      .then(async fresh => {
        const latest = this.memory.get(current.ref.url) ?? current;
        if (latest.head !== current.head || latest.base !== current.base || latest.fetched !== current.fetched)
          return latest;
        const next = { ...latest, loaded: sections.filter(s => s === section || loaded(latest, s)) };
        switch (section) {
          case "discussion":
            Object.assign(next, {
              comments: fresh.comments,
              threads: fresh.threads,
              reviews: fresh.reviews,
              unresolved: fresh.unresolved,
              discussionVersion: 1,
            });
            break;
          case "checks":
            next.checks = fresh.checks;
            break;
          case "stack":
            next.stack = fresh.stack;
            break;
        }
        await this.put(next);
        return next;
      })
      .finally(() => this.details.delete(key));
    this.details.set(key, flight);
    return flight;
  }
  diff(snapshot: Snapshot): Promise<string> {
    const key = `${snapshot.ref.repo}:${snapshot.base}:${snapshot.head}`;
    const cached = this.patches.get(key);
    if (cached !== undefined) {
      this.patches.delete(key);
      this.patches.set(key, cached);
      return Promise.resolve(cached);
    }
    const pending = this.patchFlights.get(key);
    if (pending) return pending;
    const flight = this.client
      .diff(snapshot)
      .then(patch => {
        this.patches.set(key, patch);
        let bytes = [...this.patches.values()].reduce((sum, value) => sum + Buffer.byteLength(value), 0);
        while (bytes > 32 * 1024 * 1024 || this.patches.size > cache_size) {
          const first = this.patches.keys().next().value!;
          bytes -= Buffer.byteLength(this.patches.get(first)!);
          this.patches.delete(first);
        }
        return patch;
      })
      .finally(() => this.patchFlights.delete(key));
    this.patchFlights.set(key, flight);
    return flight;
  }
  async cached(ref: Ref): Promise<Snapshot | null> {
    let snapshot = this.memory.get(ref.url);
    if (!snapshot) {
      try {
        const value: unknown = JSON.parse(await readFile(this.file(ref), "utf8"));
        if (!validSnapshot(value, ref)) return null;
        snapshot = value;
      } catch {
        return null;
      }
    }
    const newer = this.memory.get(ref.url);
    if (newer && newer.fetched >= snapshot.fetched) snapshot = newer;
    this.remember(snapshot);
    void this.retain(ref);
    return snapshot;
  }
  refresh(ref: Ref, afterMutation = false): Promise<Snapshot> {
    const pending = this.flights.get(ref.url);
    if (pending) return afterMutation ? pending.catch(() => {}).then(() => this.refresh(ref)) : pending;
    const flight = this.client
      .fetch(ref)
      .then(async snapshot => {
        await this.put(snapshot);
        return snapshot;
      })
      .finally(() => this.flights.delete(ref.url));
    this.flights.set(ref.url, flight);
    return flight;
  }
  async status(snapshot: Snapshot, refresh = true): Promise<Snapshot> {
    const base = await (this.flights.get(snapshot.ref.url) ?? Promise.resolve(snapshot));
    const fresh = await this.client.status(base, refresh);
    const latest = this.memory.get(snapshot.ref.url);
    if (latest && latest.fetched > base.fetched) return latest;
    const next =
      !refresh && latest
        ? {
            ...latest,
            viewerReview: fresh.viewerReview,
            checkSummary: fresh.checkSummary,
            unresolved: fresh.unresolved,
            statusFetched: fresh.statusFetched,
          }
        : fresh;
    await this.put(next);
    return next;
  }
  private async put(snapshot: Snapshot): Promise<void> {
    this.remember(snapshot);
    await this.retain(snapshot.ref, snapshot);
  }
  private remember(snapshot: Snapshot): void {
    this.memory.delete(snapshot.ref.url);
    this.memory.set(snapshot.ref.url, snapshot);
    while (this.memory.size > cache_size) this.memory.delete(this.memory.keys().next().value!);
  }
  private async retain(ref: Ref, snapshot?: Snapshot): Promise<void> {
    const work = (cacheWrites.get(this.directory) ?? Promise.resolve()).then(async () => {
      try {
        const file = this.file(ref);
        if (snapshot) {
          await mkdir(this.directory, { recursive: true, mode: 0o700 });
          const temporary = file + `.${process.pid}.${crypto.randomUUID()}.tmp`;
          await writeFile(temporary, JSON.stringify(snapshot), { mode: 0o600 });
          await rename(temporary, file);
        }
        const accessed = (lastAccess = Math.max(Date.now(), lastAccess + 1)) / 1000;
        await utimes(file, accessed, accessed);
        const entries = await Promise.all(
          (await readdir(this.directory))
            .filter(name => /^[a-f0-9]{64}\.json$/.test(name))
            .map(async name => {
              const path = join(this.directory, name);
              return { path, accessed: (await stat(path)).mtimeMs };
            }),
        );
        entries.sort((a, b) => b.accessed - a.accessed);
        for (const entry of entries.slice(cache_size)) {
          await rm(entry.path, { force: true });
          for (const [url, value] of this.memory) if (this.file(value.ref) === entry.path) this.memory.delete(url);
        }
      } catch {
        /* The live view still works on a read-only filesystem. */
      }
    });
    cacheWrites.set(this.directory, work);
    await work;
    if (cacheWrites.get(this.directory) === work) cacheWrites.delete(this.directory);
  }
}
function validSnapshot(value: unknown, ref: Ref): value is Snapshot {
  const v = object(value);
  const strings = ["title", "body", "mergeable", "mergeState", "decision", "head", "base", "headBranch", "baseBranch"];
  return (
    object(v.ref).url === ref.url &&
    object(v.ref).repo === ref.repo &&
    object(v.ref).number === ref.number &&
    (v.author === undefined || typeof v.author === "string") &&
    strings.every(key => typeof v[key] === "string") &&
    [v.head, v.base].every(sha => /^[a-f0-9]{40,64}$/i.test(string(sha))) &&
    ["OPEN", "CLOSED", "MERGED"].includes(string(v.state)) &&
    typeof v.draft === "boolean" &&
    typeof v.autoMerge === "boolean" &&
    (v.unresolved === undefined ||
      (typeof v.unresolved === "number" && Number.isSafeInteger(v.unresolved) && v.unresolved >= 0)) &&
    (v.discussionVersion === undefined || v.discussionVersion === 1) &&
    (v.loaded === undefined ||
      (Array.isArray(v.loaded) && v.loaded.every(s => ["discussion", "checks", "stack"].includes(string(s))))) &&
    (v.checkSummary === undefined || ["none", "pending", "failed", "passed"].includes(string(v.checkSummary))) &&
    ["createdAt", "updatedAt"].every(key => v[key] === undefined || typeof v[key] === "string") &&
    (v.statusFetched === undefined || (typeof v.statusFetched === "number" && Number.isFinite(v.statusFetched))) &&
    typeof v.fetched === "number" &&
    Number.isFinite(v.fetched) &&
    ["reviewers", "labels"].every(key => Array.isArray(v[key]) && array(v[key]).every(s => typeof s === "string")) &&
    (v.viewerReview === undefined ||
      (typeof object(v.viewerReview).author === "string" && typeof object(v.viewerReview).state === "string")) &&
    Array.isArray(v.reviews) &&
    v.reviews.every(r => typeof object(r).author === "string" && typeof object(r).state === "string") &&
    Array.isArray(v.comments) &&
    v.comments.every(validComment) &&
    Array.isArray(v.threads) &&
    v.threads.every(t => {
      const thread = object(t);
      return (
        typeof thread.id === "string" &&
        typeof thread.path === "string" &&
        typeof thread.resolved === "boolean" &&
        Array.isArray(thread.comments) &&
        thread.comments.every(validComment) &&
        ["line", "startLine"].every(
          key => thread[key] === undefined || (Number.isSafeInteger(thread[key]) && Number(thread[key]) > 0),
        ) &&
        (thread.side === undefined || thread.side === "LEFT" || thread.side === "RIGHT") &&
        (thread.outdated === undefined || typeof thread.outdated === "boolean")
      );
    }) &&
    Array.isArray(v.checks) &&
    v.checks.every(
      c =>
        typeof object(c).title === "string" &&
        (object(c).summary === undefined || typeof object(c).summary === "string") &&
        ["pending", "failed", "passed"].includes(string(object(c).state)) &&
        ["id"].every(key => object(c)[key] === undefined || /^[1-9]\d*$/.test(string(object(c)[key]))),
    ) &&
    Array.isArray(v.stack) &&
    v.stack.every(r => {
      const value = object(r),
        linked = parse(string(value.url));
      return (
        linked?.repo === ref.repo &&
        value.repo === linked.repo &&
        value.number === linked.number &&
        value.url === linked.url &&
        ["title", "headBranch", "baseBranch"].every(key => typeof value[key] === "string") &&
        ["OPEN", "CLOSED", "MERGED"].includes(string(value.state)) &&
        typeof value.draft === "boolean"
      );
    })
  );
}

function validComment(value: unknown): boolean {
  const c = object(value);
  return (
    ["author", "body", "at", "path"].every(key => typeof c[key] === "string") &&
    ["url", "diffHunk"].every(key => c[key] === undefined || typeof c[key] === "string")
  );
}
export function location(thread: Thread): string {
  return (
    thread.path +
    (thread.line
      ? `:${thread.startLine && thread.startLine !== thread.line ? thread.startLine + "-" : ""}${thread.line}`
      : "") +
    (thread.side === "LEFT" ? " (old side)" : "") +
    (thread.outdated ? " (outdated)" : "")
  );
}
/** GitHub's saved diff, with both old and new line numbers. */
export function commentSnippet(thread: Thread): string[] {
  const hunk = thread.comments.find(c => c.diffHunk)?.diffHunk;
  if (!hunk) return [];
  let old = 0,
    next = 0;
  const lines: { text: string; line: number }[] = [];
  for (const text of hunk.split("\n")) {
    const header = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(text);
    if (header) {
      old = Number(header[1]);
      next = Number(header[2]);
      continue;
    }
    if (![" ", "+", "-"].includes(text[0])) continue;
    const removed = text[0] === "-",
      added = text[0] === "+";
    lines.push({
      text: `${added ? "" : old}\t${removed ? "" : next}\t${text}`,
      line: thread.side === "LEFT" ? (added ? 0 : old) : removed ? 0 : next,
    });
    if (!added) old++;
    if (!removed) next++;
  }
  const target = lines.findIndex(l => l.line === thread.line),
    end = target < 0 ? lines.length : target + 1;
  return lines.slice(Math.max(0, end - 8), end).map(l => l.text.replaceAll("\t", "  "));
}
export function commentPrompt(snapshot: Snapshot, comment: Comment, thread?: Thread): string {
  return [
    `PR comment on ${snapshot.ref.url}`,
    comment.url || "",
    thread ? `File: ${location(thread)}` : comment.path ? `File: ${comment.path}` : "",
    `@${comment.author} (${comment.at}):`,
    comment.body,
    ...(thread && commentSnippet(thread).length
      ? ["Code context (old / new line):", "```diff", ...commentSnippet(thread), "```"]
      : []),
  ]
    .filter(Boolean)
    .join("\n");
}
