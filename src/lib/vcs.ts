import { join, isAbsolute, normalize, sep } from "node:path";
import { tmpdir } from "node:os";
import { rmSync, existsSync, lstatSync, realpathSync } from "node:fs";
import { git, tryGit, remoteDefaultBranch } from "./git.ts";
import { requireBox } from "./box.ts";
import { upsertBox } from "./registry.ts";
import {
  commitsAhead,
  protectCurrentLineage,
  snapshotAbandonedLineage,
  listRecoveryRefs,
  isReachableFromRemote,
} from "./recovery.ts";
import type { LooseCommit, RigBox } from "../types.ts";

/** Unit separator — safe field delimiter for `git log --format`. */
const FIELD = "\x1f";

export interface CommitOptions {
  /** Required for a normal commit; optional with `amend` (keeps the old message). */
  message?: string;
  /** Stage tracked modifications (`git commit -a`). */
  all?: boolean;
  /** Stage everything incl. new/deleted files (`git add -A`) before committing. */
  addAll?: boolean;
  noVerify?: boolean;
  /** Rewrite the top commit (`git commit --amend`) instead of adding a new one. */
  amend?: boolean;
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

  const args = ["-C", box.dir, "commit"];
  if (options.amend) {
    // Amend rewrites the top commit — the pre-amend version would be orphaned.
    // Stamp it first (append-only) so the original is never lost to GC.
    snapshotAbandonedLineage(box);
    args.push("--amend");
    if (options.message) args.push("-m", options.message);
    else args.push("--no-edit");
  } else {
    if (!options.message) {
      throw new Error("A commit message is required (omit only with --amend).");
    }
    args.push("-m", options.message);
  }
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
  /**
   * The remote tip the caller has *seen* and is consciously overwriting. Escape
   * hatch for force-pushing a branch this box didn't push itself (e.g. a rebased
   * PR branch picked up in a later box). Still a lease — if the real tip differs,
   * the push is refused, so a concurrent writer is never clobbered.
   */
  expect?: string;
}

export interface PushResult {
  branch: string;
  head: string;
}

/**
 * Push the box's detached HEAD straight to `origin/<branch>` — no local branch,
 * box stays detached. Guarded: refuses the default/protected branch and empty
 * pushes. `force` leases against what THIS box last pushed (no pre-fetch), so it
 * only ever overwrites this box's own work and never becomes a bare force.
 */
export function pushBox(id: string, options: PushOptions): PushResult {
  const box = requireBox(id);
  assertPushable(box, options.branch);
  const head = git(["-C", box.dir, "rev-parse", "HEAD"]);
  const args = ["-C", box.dir, "push", "origin", `HEAD:refs/heads/${options.branch}`];

  if (options.force) {
    // Lease against what THIS box last put on the branch — or, when given, the
    // tip the caller explicitly says it has seen (--expect). NOT a fresh fetch:
    // a fresh fetch would reset the baseline to "now" and make force-with-lease
    // a bare force. Either way it stays a lease and refuses unseen work.
    const baseline = options.expect
      ? resolveExpectedTip(box, options.expect)
      : leaseBaseline(box, options.branch);
    args.push(`--force-with-lease=${options.branch}:${baseline}`);
  }

  try {
    git(args);
  } catch (error) {
    const message = (error as Error).message;
    if (/stale info/i.test(message)) {
      throw new Error(
        `${message}\n→ "${options.branch}" changed on the remote since this box last saw it — force refused to protect that work. Run \`rigd checkout origin/${options.branch}\` to inspect it, then re-decide.`,
      );
    }
    if (/rejected|non-fast-forward|fetch first/i.test(message)) {
      throw new Error(
        `${message}\n→ "${options.branch}" has commits this box doesn't. Pass --force to overwrite (only after you've seen them).`,
      );
    }
    throw error;
  }

  recordPush(box, options.branch, head);
  return { branch: options.branch, head };
}

/**
 * The sha a force's lease must match: what THIS box last pushed to the branch.
 * Force only applies to branches the box pushed — anything else fails closed, so
 * a force can never overwrite a branch the box doesn't own. The lease still
 * catches a concurrent writer that moved the branch since our last push.
 */
function leaseBaseline(box: RigBox, branch: string): string {
  const lastPushed = box.pushed?.[branch];
  if (lastPushed) return lastPushed;
  throw new Error(
    `Refusing to force-push "${branch}": this box hasn't pushed it, so --force would overwrite work it doesn't own. ` +
      `Push to a new branch, push without --force (for a fast-forward), or pass --expect <sha> with the tip you've seen.`,
  );
}

/**
 * Resolve an `--expect` value to a local object sha. `force-with-lease` compares
 * the remote ref against this locally, so the object must be present — fetch the
 * branch first (`rigd checkout origin/<branch>`) if it isn't. Fails clearly
 * rather than letting git emit a cryptic lease error.
 */
function resolveExpectedTip(box: RigBox, expect: string): string {
  const sha = tryGit(["-C", box.dir, "rev-parse", "--verify", "--quiet", `${expect}^{commit}`]);
  if (!sha) {
    throw new Error(
      `Can't resolve --expect "${expect}" locally. Fetch the branch first ` +
        `(e.g. \`rigd checkout origin/<branch>\`), then pass the tip you saw.`,
    );
  }
  return sha;
}

/** Remember what we put on the branch, so a later force can lease against it. */
function recordPush(box: RigBox, branch: string, head: string): void {
  upsertBox({ ...box, pushed: { ...(box.pushed ?? {}), [branch]: head } });
}

export interface CommitsView {
  /** Commits ahead of the box's base, each flagged with whether it's on a remote. */
  ahead: Array<LooseCommit & { pushed: boolean }>;
  /** Detached lineages held by recovery refs that aren't in the current lineage. */
  recovered: Array<{ ref: string; sha: string; message: string }>;
}

/** The box's commits ahead of base, plus any abandoned lineages still recoverable. */
export function commitsView(id: string): CommitsView {
  const box = requireBox(id);
  const ahead = reconcileLooseCommits(id).map((commit) => ({
    ...commit,
    pushed: isReachableFromRemote(box.dir, commit.sha),
  }));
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

/** The remote's default branch (shared with box creation). */
function defaultBranch(box: RigBox): string | null {
  return remoteDefaultBranch(box.dir);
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
  /** Paths to delete from the branch (must currently exist on it). */
  removals?: string[];
  message: string;
}

export interface TouchResult {
  branch: string;
  commit: string;
  /** Files whose existing (differing) content on the branch was replaced. */
  overwrites: string[];
  /** Files deleted from the branch. */
  removed: string[];
}

/**
 * Patch an origin branch with the given files — taken from the box — using git
 * plumbing, with **no checkout** (the box's HEAD never moves). Builds the new
 * tree in a throwaway index over the branch tip, commits it, and pushes.
 */
export function touchBranch(id: string, options: TouchOptions): TouchResult {
  const box = requireBox(id);
  assertNotProtected(box, options.branch);
  assertIdentity(box);
  const removals = options.removals ?? [];
  if (options.files.length === 0 && removals.length === 0) {
    throw new Error("Nothing to do. Give -f <file> to add/update and/or --rm <file> to delete.");
  }

  const tip = resolveRemoteTip(box, options.branch);
  const indexFile = join(tmpdir(), `rigd-index-${process.pid}-${Date.now()}`);
  const env = { ...process.env, GIT_INDEX_FILE: indexFile };
  try {
    git(["-C", box.dir, "read-tree", tip], { env });
    const overwrites: string[] = [];
    for (const rel of options.files) {
      if (stageFileFromBox(box, tip, rel, env)) overwrites.push(rel);
    }
    for (const rel of removals) {
      removeFileFromIndex(box, tip, options.branch, rel, env);
    }
    const newTree = git(["-C", box.dir, "write-tree"], { env });
    if (newTree === git(["-C", box.dir, "rev-parse", `${tip}^{tree}`])) {
      throw new Error(`No changes — the given file(s) already match "${options.branch}".`);
    }
    const commit = git(["-C", box.dir, "commit-tree", newTree, "-p", tip, "-m", options.message]);
    pushCommitToBranch(box, commit, options.branch);
    return { branch: options.branch, commit, overwrites, removed: removals };
  } finally {
    rmSync(indexFile, { force: true });
  }
}

/** Drop a path from the temp index so the new tree omits it. Must exist on the branch. */
function removeFileFromIndex(
  box: RigBox,
  tip: string,
  branch: string,
  rel: string,
  env: NodeJS.ProcessEnv,
): void {
  assertInsideBox(rel);
  if (treeEntryOnBranch(box.dir, tip, rel) === null) {
    throw new Error(`Can't remove "${rel}" — it isn't a file on "${branch}".`);
  }
  git(["-C", box.dir, "update-index", "--force-remove", rel], { env });
}

/** Fetch the branch and return its tip, distinguishing not-found from unreachable. */
function resolveRemoteTip(box: RigBox, branch: string): string {
  let fetchError: string | null = null;
  try {
    // Explicit refspec so the tracking ref lands even in a single-branch clone.
    git(["-C", box.dir, "fetch", "origin", `+refs/heads/${branch}:refs/remotes/origin/${branch}`]);
  } catch (error) {
    fetchError = (error as Error).message;
  }
  const tip = tryGit([
    "-C",
    box.dir,
    "rev-parse",
    "--verify",
    "--quiet",
    `refs/remotes/origin/${branch}`,
  ]);
  if (tip) return tip;
  if (fetchError && !/couldn't find remote ref|no such ref|not found|does not appear/i.test(fetchError)) {
    throw new Error(`Could not reach origin to fetch "${branch}": ${fetchError}`);
  }
  throw new Error(`Branch "${branch}" not found on origin. \`touch\` patches existing branches.`);
}

/**
 * Hash a box file into a blob and stage it in the temp index, preserving a blob
 * mode. Returns true if it replaced existing, *differing* content on the branch.
 */
function stageFileFromBox(box: RigBox, tip: string, rel: string, env: NodeJS.ProcessEnv): boolean {
  assertInsideBox(rel);
  const full = join(box.dir, rel);
  if (!existsSync(full)) {
    throw new Error(`File not found in box "${box.id}": ${rel}`);
  }
  assertNotSymlink(box, rel, full);
  const blob = git(["-C", box.dir, "hash-object", "-w", "--", rel]);
  const existing = treeEntryOnBranch(box.dir, tip, rel);
  const mode = existing && isBlobMode(existing.mode) ? existing.mode : "100644";
  git(["-C", box.dir, "update-index", "--add", "--cacheinfo", `${mode},${blob},${rel}`], { env });
  return existing !== null && existing.sha !== blob;
}

/** The file's mode + blob sha on the branch tip, or null if it isn't a file there. */
function treeEntryOnBranch(
  dir: string,
  tip: string,
  rel: string,
): { mode: string; sha: string } | null {
  const out = tryGit(["-C", dir, "ls-tree", tip, "--", rel]);
  if (!out) return null;
  // "100644 blob <sha>\t<path>"
  const match = out.match(/^(\d{6})\s+\S+\s+([0-9a-f]+)\t/);
  return match ? { mode: match[1], sha: match[2] } : null;
}

/** Regular-file modes only — never a tree/symlink/submodule mode in --cacheinfo. */
function isBlobMode(mode: string): boolean {
  return mode === "100644" || mode === "100755";
}

/**
 * Refuse symlinks. `touch` hashes file *content*, so `git hash-object` would
 * dereference a symlink and write the target's bytes onto the branch as a normal
 * file — silent exfiltration (a link to `/etc/…`) or just wrong content. We also
 * reject any path whose real location escapes the box, which catches a symlinked
 * *parent* (e.g. the linked-in `node_modules`) pointing at the source repo.
 */
function assertNotSymlink(box: RigBox, rel: string, full: string): void {
  if (lstatSync(full).isSymbolicLink()) {
    throw new Error(`Refusing to touch a symlink: ${rel}. touch copies file content, not links.`);
  }
  const real = realpathSync(full);
  const boxReal = realpathSync(box.dir);
  if (real !== boxReal && !real.startsWith(boxReal + sep)) {
    throw new Error(`File resolves outside the box (via a symlinked parent): ${rel}.`);
  }
}

/** Reject absolute paths and any `..` escape before reading/hashing. */
function assertInsideBox(rel: string): void {
  if (isAbsolute(rel)) {
    throw new Error(`File path must be relative to the box, not absolute: ${rel}`);
  }
  const normalized = normalize(rel);
  if (normalized === ".." || /^\.\.[/\\]/.test(normalized)) {
    throw new Error(`File path escapes the box: ${rel}`);
  }
}

/** commit-tree needs a committer identity; fail clearly instead of cryptically. */
function assertIdentity(box: RigBox): void {
  const name = tryGit(["-C", box.dir, "config", "user.name"]);
  const email = tryGit(["-C", box.dir, "config", "user.email"]);
  if (!name || !email) {
    throw new Error(
      `No git identity for box "${box.id}" — set user.name and user.email before touch.`,
    );
  }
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
