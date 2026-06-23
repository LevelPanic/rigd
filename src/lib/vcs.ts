import { git, tryGit } from "./git.ts";
import { requireBox, boxCommitsAhead } from "./box.ts";
import { upsertBox } from "./registry.ts";
import type { LooseCommit, RigBox } from "../types.ts";

/** Unit separator — safe field delimiter for `git log --format`. */
const FIELD = "\x1f";

export interface CommitOptions {
  message: string;
  all?: boolean;
  noVerify?: boolean;
}

export interface CommitResult {
  head: string;
  commits: LooseCommit[];
}

/** Commit on the box's detached HEAD, then reconcile + protect its loose commits. */
export function commitInBox(id: string, options: CommitOptions): CommitResult {
  const box = requireBox(id);
  const args = ["-C", box.dir, "commit", "-m", options.message];
  if (options.all) args.push("--all");
  if (options.noVerify) args.push("--no-verify");
  git(args);
  const commits = reconcileLooseCommits(id);
  return { head: git(["-C", box.dir, "rev-parse", "HEAD"]), commits };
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
 * pushes; force is `--force-with-lease` only (never a bare force).
 */
export function pushBox(id: string, options: PushOptions): PushResult {
  const box = requireBox(id);
  assertPushable(box, options.branch);
  const head = git(["-C", box.dir, "rev-parse", "HEAD"]);
  const args = ["-C", box.dir, "push", "origin", `HEAD:refs/heads/${options.branch}`];
  if (options.force) args.push("--force-with-lease");
  try {
    git(args);
  } catch (error) {
    const message = (error as Error).message;
    if (/rejected|non-fast-forward|fetch first/i.test(message)) {
      throw new Error(
        `${message}\n→ Remote "${options.branch}" moved. Re-check, then pass --force (uses --force-with-lease).`,
      );
    }
    throw error;
  }
  return { branch: options.branch, head };
}

/** Reconcile + return the box's commits ahead of base. */
export function listLooseCommits(id: string): LooseCommit[] {
  return reconcileLooseCommits(id);
}

/**
 * Recompute the box's commits ahead of base, point a recovery ref
 * (`refs/rigd/<box>`) at HEAD so the whole detached lineage survives GC, and
 * persist the list. The single ref protects every ancestor commit.
 */
export function reconcileLooseCommits(id: string): LooseCommit[] {
  const box = requireBox(id);
  const raw = computeCommits(box);
  const ref = `refs/rigd/${box.id}`;
  if (raw.length > 0) {
    tryGit(["-C", box.dir, "update-ref", ref, git(["-C", box.dir, "rev-parse", "HEAD"])]);
  }
  const commits: LooseCommit[] = raw.map((commit) => ({ ...commit, ref }));
  upsertBox({ ...box, commits });
  return commits;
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
  if (boxCommitsAhead(box.id) === 0) {
    throw new Error(`Nothing to push — box "${box.id}" has no commits beyond ${box.base}.`);
  }
}

/** The remote's default branch (e.g. "main"), if its HEAD is known locally. */
function defaultBranch(box: RigBox): string | null {
  const out = tryGit(["-C", box.dir, "symbolic-ref", "--quiet", "refs/remotes/origin/HEAD"]);
  return out ? out.replace("refs/remotes/origin/", "") : null;
}
