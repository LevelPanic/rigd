import { existsSync } from "node:fs";
import { basename } from "node:path";
import { git, tryGit, fetchRemoteBranch, remoteDefaultBranch } from "./git.ts";
import { boxDir } from "./paths.ts";
import { linkInto } from "./symlinks.ts";
import { loadRegistry, upsertBox, getBox, deleteBox } from "./registry.ts";
import {
  commitsAhead,
  protectCurrentLineage,
  snapshotAbandonedLineage,
  pruneSafeRecoveryRefs,
} from "./recovery.ts";
import type { RigBox } from "../types.ts";

/** Last-resort base when the remote's default branch can't be determined. */
const FALLBACK_BASE = "origin/main";

export interface CreateBoxOptions {
  /** Path inside (or at) the source repo. Defaults to the caller's cwd. */
  sourceRepo: string;
  /** Ref to detach at, e.g. "origin/main" (default) or a branch/sha. */
  base?: string;
  /** Explicit box id; auto-derived from the repo name when omitted. */
  name?: string;
}

export interface CreatedBox {
  box: RigBox;
  linked: string[];
}

/** Create a detached box: worktree at `base`, deps symlinked in, registered. */
export function createBox(options: CreateBoxOptions): CreatedBox {
  const repoRoot = resolveRepoRoot(options.sourceRepo);
  const base = options.base ?? resolveDefaultBase(repoRoot);
  const id = options.name ?? deriveBoxId(repoRoot);
  validateBoxId(id); // a bad id silently corrupts refs/rigd/<id>/… recovery refs
  const dir = boxDir(id);
  if (existsSync(dir)) {
    throw new Error(`Box "${id}" already exists at ${dir}.`);
  }

  fetchBase(repoRoot, base);
  git(["-C", repoRoot, "worktree", "add", "--detach", dir, base]);
  const linked = linkInto(repoRoot, dir);
  const box: RigBox = {
    id,
    repoRoot,
    dir,
    base,
    headCommit: git(["-C", dir, "rev-parse", "HEAD"]),
    createdAt: new Date().toISOString(),
    processes: [],
    commits: [],
  };
  upsertBox(box);
  return { box, linked };
}

export function listBoxes(): RigBox[] {
  return loadRegistry().boxes;
}

/**
 * Remove a box's worktree and registry entry. Cleans up recovery refs whose
 * work is already on a remote (so reusing the id later is pristine) but keeps —
 * and returns — any refs holding **unpushed** work, so nothing is lost.
 */
export function removeBox(id: string, force = false): string[] {
  const box = requireBox(id);
  protectCurrentLineage(box); // capture any unpushed current work before the worktree goes
  const kept = pruneSafeRecoveryRefs(box); // drop pushed refs, keep unpushed
  const args = ["-C", box.repoRoot, "worktree", "remove", box.dir];
  if (force) args.push("--force");
  git(args);
  deleteBox(id);
  return kept;
}

/** Re-sync a box to the latest of its base: fetch + detached reset. */
export function syncBox(id: string, force = false): string {
  const box = requireBox(id);
  // sync means "give me the latest": a swallowed fetch would silently reset to a
  // stale base. Require it when the base is a remote branch (fail loud if offline).
  if (box.base.startsWith("origin/")) {
    fetchRemoteBranch(box.dir, box.base.slice("origin/".length), { required: true });
  }
  if (!force) assertSafeToLeave(box);
  else snapshotAbandonedLineage(box); // --force: keep any work we're about to reset off
  git(["-C", box.dir, "checkout", "--detach", box.base]);
  const headCommit = git(["-C", box.dir, "rev-parse", "HEAD"]);
  upsertBox({ ...box, headCommit });
  return headCommit;
}

/**
 * Switch what a box tracks. Detached checkout to any ref; `base` becomes the new
 * ref so future `sync`s target it. This is how a box "roams" branches while
 * staying detached (so it never owns a branch and many boxes can coexist).
 */
export function checkoutBox(id: string, ref: string, force = false): string {
  const box = requireBox(id);
  const target = resolveCheckoutRef(box, ref);
  if (!force) assertSafeToLeave(box);
  else snapshotAbandonedLineage(box); // --force: keep any work we're about to switch off
  git(["-C", box.dir, "checkout", "--detach", target]);
  const headCommit = git(["-C", box.dir, "rev-parse", "HEAD"]);
  upsertBox({ ...box, base: target, headCommit });
  return headCommit;
}

/**
 * Normalize a checkout ref + refresh it. A bare branch name that exists on the
 * remote becomes `origin/<name>` (so the box tracks the remote and `sync`
 * refreshes it); a sha/tag/already-qualified ref is used as-is.
 */
function resolveCheckoutRef(box: RigBox, ref: string): string {
  if (ref.startsWith("origin/")) {
    fetchRemoteBranch(box.dir, ref.slice("origin/".length));
    return ref;
  }
  fetchRemoteBranch(box.dir, ref);
  const asRemote = tryGit([
    "-C",
    box.dir,
    "rev-parse",
    "--verify",
    "--quiet",
    `refs/remotes/origin/${ref}`,
  ]);
  return asRemote ? `origin/${ref}` : ref;
}

/** Commits the box has that aren't in its base — i.e. its unpushed work. */
export function boxCommitsAhead(id: string): number {
  const box = requireBox(id);
  return commitsAhead(box.dir, box.base);
}

export function requireBox(id: string): RigBox {
  const box = getBox(id);
  if (!box) throw new Error(`No box named "${id}". See \`rigd ls\`.`);
  return box;
}

function resolveRepoRoot(repo: string): string {
  return git(["-C", repo, "rev-parse", "--show-toplevel"]);
}

/** Best-effort refresh of the remote-tracking ref before detaching at it. */
function fetchBase(repoRoot: string, base: string): void {
  if (!base.startsWith("origin/")) return;
  fetchRemoteBranch(repoRoot, base.slice("origin/".length));
}

/** The base a box detaches at when `--base` is omitted: the remote's real default branch. */
function resolveDefaultBase(repoRoot: string): string {
  const branch = remoteDefaultBranch(repoRoot);
  return branch ? `origin/${branch}` : FALLBACK_BASE;
}

/** Chars both a git ref path and a filesystem dir tolerate without escaping. */
const SAFE_BOX_ID = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

/**
 * Reject ids that would corrupt `refs/rigd/<id>/…` (a space/`~`/`:` makes the ref
 * invalid; git then silently no-ops the recovery write) or escape the boxes dir.
 */
function validateBoxId(id: string): void {
  if (!SAFE_BOX_ID.test(id) || id.includes("..") || id.toLowerCase().endsWith(".lock")) {
    throw new Error(
      `Invalid box id "${id}". Use letters, digits and "._-" only ` +
        `(must start alphanumeric; no "..", no ".lock" suffix).`,
    );
  }
}

/** Coerce a repo basename into a valid box id (auto-derive can't fail on the user). */
function sanitizeBoxId(raw: string): string {
  const slug = raw
    .replace(/[^A-Za-z0-9._-]+/g, "-")
    .replace(/\.{2,}/g, ".")
    .replace(/^[-._]+/, "")
    .replace(/\.lock$/i, "");
  return SAFE_BOX_ID.test(slug) ? slug : "box";
}

/** Repo name (sanitized), suffixed (`-2`, `-3`, …) when boxes already use it. */
function deriveBoxId(repoRoot: string): string {
  const name = sanitizeBoxId(basename(repoRoot));
  const taken = new Set(listBoxes().map((box) => box.id));
  if (!taken.has(name)) return name;
  let suffix = 2;
  while (taken.has(`${name}-${suffix}`)) suffix += 1;
  return `${name}-${suffix}`;
}

/**
 * Tracked, uncommitted changes only. Untracked files are ignored — notably
 * rigd's own symlinked `node_modules` (a `node_modules/` gitignore rule won't
 * match them, since a symlink isn't a directory), but also any new file: a
 * detached checkout/reset carries untracked files over rather than stranding
 * them, so they're never a reason to refuse leaving the base.
 */
function isDirty(dir: string): boolean {
  return git(["-C", dir, "status", "--porcelain", "--untracked-files=no"]).length > 0;
}

/**
 * Refuse to move HEAD off the base when it would strand work — either
 * uncommitted changes, or commits not yet in the base (which a detached reset
 * would abandon). `--force` overrides; abandoned commits remain in the reflog.
 */
function assertSafeToLeave(box: RigBox): void {
  if (isDirty(box.dir)) {
    throw new Error(
      `Box "${box.id}" has uncommitted changes. Commit/stash, or pass --force to discard them.`,
    );
  }
  const ahead = commitsAhead(box.dir, box.base);
  if (ahead > 0) {
    throw new Error(
      `Box "${box.id}" has ${ahead} commit(s) not in ${box.base}. ` +
        `Push them first (rigd push), or pass --force to move off them.`,
    );
  }
}
