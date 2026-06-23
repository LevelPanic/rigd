import { join } from "node:path";
import { tmpdir } from "node:os";
import { rmSync, existsSync } from "node:fs";
import { git, tryGit } from "./git.ts";
import { requireBox } from "./box.ts";
import { upsertBox } from "./registry.ts";
import { commitsAhead, protectCurrentLineage, listRecoveryRefs } from "./recovery.ts";
import type { LooseCommit, RigBox } from "../types.ts";

/** Unit separator — safe field delimiter for `git log --format`. */
const FIELD = "\x1f";

export interface CommitOptions {
  message: string;
  /** Stage tracked modifications (`git commit -a`). */
  all?: boolean;
  /** Stage everything incl. new/deleted files (`git add -A`) before committing. */
  addAll?: boolean;
  noVerify?: boolean;
}

export interface CommitResult {
  head: string;
  commits: LooseCommit[];
  /** Untracked files left uncommitted (relevant unless `addAll`). */
  untracked: number;
}

/** Commit on the box's detached HEAD, then reconcile + protect its loose commits. */
export function commitInBox(id: string, options: CommitOptions): CommitResult {
  const box = requireBox(id);
  if (options.addAll) git(["-C", box.dir, "add", "-A"]);

  const args = ["-C", box.dir, "commit", "-m", options.message];
  if (options.all && !options.addAll) args.push("--all");
  if (options.noVerify) args.push("--no-verify");
  git(args);

  const commits = reconcileLooseCommits(id);
  return {
    head: git(["-C", box.dir, "rev-parse", "HEAD"]),
    commits,
    untracked: untrackedCount(box.dir),
  };
}

export interface PushOptions {
  branch: string;
  force?: boolean;
}

export interface PushResult {
  branch: string;
  head: string;
}

/**
 * Push the box's detached HEAD straight to `origin/<branch>` — no local branch,
 * box stays detached. Guarded: refuses the default/protected branch and empty
 * pushes. `force` fetches the target first to establish a real lease, then uses
 * `--force-with-lease` (never a bare force).
 */
export function pushBox(id: string, options: PushOptions): PushResult {
  const box = requireBox(id);
  assertPushable(box, options.branch);
  const head = git(["-C", box.dir, "rev-parse", "HEAD"]);
  const args = ["-C", box.dir, "push", "origin", `HEAD:refs/heads/${options.branch}`];

  if (options.force) {
    // A lease needs a baseline: fetch the target, then require the remote to
    // still be at that value. Without this, --force-with-lease can't protect a
    // branch the box never fetched (it silently no-ops or errors "stale info").
    tryGit(["-C", box.dir, "fetch", "origin", options.branch]);
    const remoteSha = tryGit([
      "-C",
      box.dir,
      "rev-parse",
      "--verify",
      "--quiet",
      `refs/remotes/origin/${options.branch}`,
    ]);
    if (remoteSha) {
      args.push(`--force-with-lease=${options.branch}:${remoteSha}`);
    }
    // else: the branch is new on the remote → a normal push creates it; no force needed.
  }

  try {
    git(args);
  } catch (error) {
    const message = (error as Error).message;
    if (/rejected|non-fast-forward|fetch first|stale info/i.test(message)) {
      throw new Error(
        `${message}\n→ Remote "${options.branch}" moved since fetch. Re-run with --force to retry against the new tip.`,
      );
    }
    throw error;
  }
  return { branch: options.branch, head };
}

export interface CommitsView {
  /** Commits ahead of the box's base (its active work). */
  ahead: LooseCommit[];
  /** Detached lineages held by recovery refs that aren't in the current lineage. */
  recovered: Array<{ ref: string; sha: string; message: string }>;
}

/** The box's commits ahead of base, plus any abandoned lineages still recoverable. */
export function commitsView(id: string): CommitsView {
  const box = requireBox(id);
  const ahead = reconcileLooseCommits(id);
  const recovered = listRecoveryRefs(box)
    .filter((entry) => !entry.ref.endsWith("/head")) // the head ref is the current lineage
    .filter((entry) => !isAncestor(box.dir, entry.sha, "HEAD")) // skip what's already current
    .map((entry) => ({ ref: entry.ref, sha: entry.sha, message: subjectOf(box.dir, entry.sha) }));
  return { ahead, recovered };
}

/** Recompute the box's commits ahead of base, protect them, and persist. */
export function reconcileLooseCommits(id: string): LooseCommit[] {
  const box = requireBox(id);
  const headRef = `refs/rigd/${box.id}/head`;
  const ahead = computeCommits(box).map((commit) => ({ ...commit, ref: headRef }));
  protectCurrentLineage(box);
  upsertBox({ ...box, commits: ahead });
  return ahead;
}

function computeCommits(box: RigBox): Array<Omit<LooseCommit, "ref">> {
  const out = tryGit([
    "-C",
    box.dir,
    "log",
    `--format=%H${FIELD}%s${FIELD}%cI`,
    `${box.base}..HEAD`,
  ]);
  if (!out) return [];
  return out
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      const [sha, message, createdAt] = line.split(FIELD);
      return { sha, message, createdAt };
    });
}

function assertPushable(box: RigBox, branch: string): void {
  if (protectedBranchSet(box).has(branch)) {
    throw new Error(`Refusing to push to "${branch}" (default/protected). Use a feature branch + PR.`);
  }
  if (commitsAhead(box.dir, box.base) === 0) {
    throw new Error(`Nothing to push — box "${box.id}" has no commits beyond ${box.base}.`);
  }
}

/** Branches rigd won't write to directly (push/touch): main, master, origin's default. */
function protectedBranchSet(box: RigBox): Set<string> {
  return new Set(
    ["main", "master", defaultBranch(box)].filter((name): name is string => Boolean(name)),
  );
}

/**
 * The remote's default branch. Prefers the locally-known `origin/HEAD`; falls
 * back to asking the remote (`ls-remote --symref`) so a non-standard default
 * (`trunk`, `develop`) is still protected even when `origin/HEAD` isn't set.
 */
function defaultBranch(box: RigBox): string | null {
  const local = tryGit(["-C", box.dir, "symbolic-ref", "--quiet", "refs/remotes/origin/HEAD"]);
  if (local) return local.replace("refs/remotes/origin/", "");
  const remote = tryGit(["-C", box.dir, "ls-remote", "--symref", "origin", "HEAD"]);
  const match = remote?.match(/^ref:\s+refs\/heads\/(\S+)\s+HEAD/m);
  return match ? match[1] : null;
}

/** True when `ancestor` is an ancestor of (or equal to) `descendant`. */
function isAncestor(dir: string, ancestor: string, descendant: string): boolean {
  return tryGit(["-C", dir, "merge-base", "--is-ancestor", ancestor, descendant]) !== null;
}

function subjectOf(dir: string, sha: string): string {
  return tryGit(["-C", dir, "log", "-1", "--format=%s", sha]) ?? "";
}

function untrackedCount(dir: string): number {
  const out = tryGit(["-C", dir, "ls-files", "--others", "--exclude-standard"]);
  return out ? out.split("\n").filter(Boolean).length : 0;
}

// ---- touch: no-checkout branch patching --------------------------------------

export interface TouchOptions {
  branch: string;
  /** Paths (relative to the box) whose current content to write onto the branch. */
  files: string[];
  message: string;
}

export interface TouchResult {
  branch: string;
  commit: string;
}

/**
 * Patch an origin branch with the given files — taken from the box — using git
 * plumbing, with **no checkout** (the box's HEAD never moves). Builds the new
 * tree in a throwaway index over the branch tip, commits it, and pushes.
 */
export function touchBranch(id: string, options: TouchOptions): TouchResult {
  const box = requireBox(id);
  assertNotProtected(box, options.branch);
  if (options.files.length === 0) {
    throw new Error("No files given. Use: rigd touch <box> <branch> -m <msg> -f <file…>");
  }

  tryGit(["-C", box.dir, "fetch", "origin", options.branch]);
  const tip = tryGit([
    "-C",
    box.dir,
    "rev-parse",
    "--verify",
    "--quiet",
    `refs/remotes/origin/${options.branch}`,
  ]);
  if (!tip) {
    throw new Error(`Branch "${options.branch}" not found on origin. \`touch\` patches existing branches.`);
  }

  const indexFile = join(tmpdir(), `rigd-index-${process.pid}-${Date.now()}`);
  const env = { ...process.env, GIT_INDEX_FILE: indexFile };
  try {
    git(["-C", box.dir, "read-tree", tip], { env });
    for (const rel of options.files) {
      stageFileFromBox(box, tip, rel, env);
    }
    const newTree = git(["-C", box.dir, "write-tree"], { env });
    if (newTree === git(["-C", box.dir, "rev-parse", `${tip}^{tree}`])) {
      throw new Error(`No changes — the given file(s) already match "${options.branch}".`);
    }
    const commit = git(["-C", box.dir, "commit-tree", newTree, "-p", tip, "-m", options.message]);
    pushCommitToBranch(box, commit, options.branch);
    return { branch: options.branch, commit };
  } finally {
    rmSync(indexFile, { force: true });
  }
}

/** Hash a box file into a blob and stage it in the temp index, preserving mode. */
function stageFileFromBox(box: RigBox, tip: string, rel: string, env: NodeJS.ProcessEnv): void {
  if (!existsSync(join(box.dir, rel))) {
    throw new Error(`File not found in box "${box.id}": ${rel}`);
  }
  const blob = git(["-C", box.dir, "hash-object", "-w", "--", rel]);
  const mode = modeOnBranch(box.dir, tip, rel) ?? "100644";
  git(["-C", box.dir, "update-index", "--add", "--cacheinfo", `${mode},${blob},${rel}`], { env });
}

/** The file's mode on the branch tip (to preserve executability), or null if new. */
function modeOnBranch(dir: string, tip: string, rel: string): string | null {
  const out = tryGit(["-C", dir, "ls-tree", tip, "--", rel]);
  if (!out) return null;
  const mode = out.split(/\s+/)[0];
  return /^\d{6}$/.test(mode) ? mode : null;
}

function pushCommitToBranch(box: RigBox, commit: string, branch: string): void {
  try {
    git(["-C", box.dir, "push", "origin", `${commit}:refs/heads/${branch}`]);
  } catch (error) {
    const message = (error as Error).message;
    if (/rejected|non-fast-forward|fetch first/i.test(message)) {
      throw new Error(`${message}\n→ "${branch}" moved on the remote between fetch and push. Re-run touch.`);
    }
    throw error;
  }
}

function assertNotProtected(box: RigBox, branch: string): void {
  if (protectedBranchSet(box).has(branch)) {
    throw new Error(`Refusing to touch "${branch}" (default/protected). Use a feature branch.`);
  }
}
