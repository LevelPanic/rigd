import { existsSync } from "node:fs";
import { basename } from "node:path";
import { git, tryGit } from "./git.ts";
import { boxDir } from "./paths.ts";
import { linkInto } from "./symlinks.ts";
import { loadRegistry, upsertBox, getBox, deleteBox } from "./registry.ts";
import {
  commitsAhead,
  protectCurrentLineage,
  snapshotAbandonedLineage,
} from "./recovery.ts";
import type { RigBox } from "../types.ts";

/** A box always lands detached; this is the default commit it detaches at. */
const DEFAULT_BASE = "origin/main";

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
  const base = options.base ?? DEFAULT_BASE;
  const id = options.name ?? deriveBoxId(repoRoot);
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

/** Remove a box's worktree and registry entry. Unpushed commits survive via recovery refs. */
export function removeBox(id: string, force = false): void {
  const box = requireBox(id);
  protectCurrentLineage(box); // keep any unpushed work reachable after the worktree is gone
  const args = ["-C", box.repoRoot, "worktree", "remove", box.dir];
  if (force) args.push("--force");
  git(args);
  deleteBox(id);
}

/** Re-sync a box to the latest of its base: fetch + detached reset. */
export function syncBox(id: string, force = false): string {
  const box = requireBox(id);
  fetchBase(box.repoRoot, box.base);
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
  fetchBase(box.repoRoot, ref);
  if (!force) assertSafeToLeave(box);
  else snapshotAbandonedLineage(box); // --force: keep any work we're about to switch off
  git(["-C", box.dir, "checkout", "--detach", ref]);
  const headCommit = git(["-C", box.dir, "rev-parse", "HEAD"]);
  upsertBox({ ...box, base: ref, headCommit });
  return headCommit;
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
  tryGit(["-C", repoRoot, "fetch", "origin", base.slice("origin/".length)]);
}

/** Repo name, suffixed (`-2`, `-3`, …) when boxes already use it. */
function deriveBoxId(repoRoot: string): string {
  const name = basename(repoRoot);
  const taken = new Set(listBoxes().map((box) => box.id));
  if (!taken.has(name)) return name;
  let suffix = 2;
  while (taken.has(`${name}-${suffix}`)) suffix += 1;
  return `${name}-${suffix}`;
}

function isDirty(dir: string): boolean {
  return git(["-C", dir, "status", "--porcelain"]).length > 0;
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
