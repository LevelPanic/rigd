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
  const blocked = new Set(
    ["main", "master", defaultBranch(box)].filter((name): name is string => Boolean(name)),
  );
  if (blocked.has(branch)) {
    throw new Error(`Refusing to push to "${branch}" (default/protected). Use a feature branch + PR.`);
  }
  if (commitsAhead(box.dir, box.base) === 0) {
    throw new Error(`Nothing to push — box "${box.id}" has no commits beyond ${box.base}.`);
  }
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
