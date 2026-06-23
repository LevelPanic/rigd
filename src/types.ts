/**
 * Core data shapes for rigd. All types are erasable (no runtime emit) so the
 * source runs directly under Node's TypeScript stripping — no build step.
 */

/** Run state of a process spawned inside a box. */
export type ProcessStatus = "running" | "exited";

/** A command launched inside a box, tracked so agents can see/manage it. */
export interface RigProcess {
  /** Short id unique within the box. */
  id: string;
  pid: number;
  command: string;
  status: ProcessStatus;
  startedAt: string;
  /** Absolute path to the captured stdout/stderr log. */
  logFile: string;
  exitCode?: number;
}

/**
 * A commit made inside a box's detached HEAD. Recorded per box so detached
 * ("loose") commits are never lost or confused between boxes. `ref` holds the
 * recovery ref (refs/rigd/<box>/...) once attached.
 */
export interface LooseCommit {
  sha: string;
  message: string;
  createdAt: string;
  ref?: string;
}

/** A detached sandbox: a worktree with linked deps, processes, and commits. */
export interface RigBox {
  /** Unique box id (also its directory name under ~/.rigd/boxes). */
  id: string;
  /** Absolute path to the source repo this box was cut from. */
  repoRoot: string;
  /** Absolute path to the box's worktree. */
  dir: string;
  /** Base ref the box tracks, e.g. "origin/main". */
  base: string;
  /** Current detached HEAD commit. */
  headCommit: string;
  createdAt: string;
  processes: RigProcess[];
  commits: LooseCommit[];
  /** Last commit this box pushed to each branch — the baseline for force-with-lease. */
  pushed?: Record<string, string>;
}

export interface Registry {
  boxes: RigBox[];
}
