import { git, tryGit } from "./git.ts";
import type { RigBox } from "../types.ts";

/**
 * Recovery refs keep a box's detached commits from being garbage-collected.
 * They are **append-only and per-lineage** — a single mutable ref would lose
 * work in the commit→reset→commit sequence (the second commit would repoint it
 * and orphan the first lineage). Instead:
 *   - `refs/rigd/<box>/head`            → the current lineage (cheap, repointed)
 *   - `refs/rigd/<box>/abandoned-<sha>` → a lineage stamped before it's left
 * The `abandoned-*` refs are never overwritten, so nothing is ever lost.
 */
function namespaceFor(box: RigBox): string {
  return `refs/rigd/${box.id}`;
}

/** Count of commits reachable from HEAD but not from `base` (tolerant of a stale box). */
export function commitsAhead(dir: string, base: string): number {
  const out = tryGit(["-C", dir, "rev-list", "--count", `${base}..HEAD`]);
  return out ? Number.parseInt(out, 10) || 0 : 0;
}

/** Point the box's `head` recovery ref at HEAD so the current lineage survives GC. */
export function protectCurrentLineage(box: RigBox): void {
  if (commitsAhead(box.dir, box.base) === 0) return;
  const head = git(["-C", box.dir, "rev-parse", "HEAD"]);
  // Hard-fail (not tryGit): this write IS the anti-data-loss guarantee. A
  // swallowed failure (e.g. an invalid ref name) would leave loose commits
  // unprotected while everything reported success — the worst possible outcome.
  git(["-C", box.dir, "update-ref", `${namespaceFor(box)}/head`, head]);
}

/**
 * Stamp a permanent per-lineage ref before HEAD moves off committed work
 * (forced sync/checkout, or `down`). Returns the ref, or null if nothing was
 * ahead of base to protect. Keyed by the commit sha, so it never overwrites.
 */
export function snapshotAbandonedLineage(box: RigBox): string | null {
  if (commitsAhead(box.dir, box.base) === 0) return null;
  const head = git(["-C", box.dir, "rev-parse", "HEAD"]);
  const ref = `${namespaceFor(box)}/abandoned-${head}`;
  // Hard-fail: this is the snapshot taken right before HEAD leaves committed
  // work. If it can't be written, the caller must NOT proceed to discard it.
  git(["-C", box.dir, "update-ref", ref, head]);
  return ref;
}

/** Whether a commit is reachable from any remote branch (i.e. already pushed). */
export function isReachableFromRemote(dir: string, sha: string): boolean {
  const out = tryGit(["-C", dir, "branch", "-r", "--contains", sha]);
  return !!out && out.trim().length > 0;
}

/**
 * Delete recovery refs whose commits are already on a remote (safe — the work
 * is preserved elsewhere); keep the rest so unpushed work is never lost.
 * Returns the refs that were kept.
 *
 * "On a remote" is judged from local `origin/*` tracking refs, which can be
 * stale (branch deleted/rewound upstream). So we **refresh + prune** first; if
 * the remote is unreachable we **fail closed** — keep every ref rather than risk
 * deleting the last durable copy of unpushed work.
 */
export function pruneSafeRecoveryRefs(box: RigBox): string[] {
  const refs = listRecoveryRefs(box);
  // Explicit all-branches refspec: a single-branch clone's default refspec only
  // refreshes one branch, so work pushed to a feature branch would look "not on
  // the remote" and be kept forever. This mirrors every branch, then prunes.
  const refreshed =
    tryGit(["-C", box.dir, "fetch", "--prune", "origin", "+refs/heads/*:refs/remotes/origin/*"]) !==
    null;
  if (!refreshed) return refs.map((entry) => entry.ref); // offline → keep all

  const kept: string[] = [];
  for (const { ref, sha } of refs) {
    if (isReachableFromRemote(box.dir, sha)) {
      tryGit(["-C", box.dir, "update-ref", "-d", ref]);
    } else {
      kept.push(ref);
    }
  }
  return kept;
}

/** All recovery refs for a box, with the commit each points at. */
export function listRecoveryRefs(box: RigBox): Array<{ ref: string; sha: string }> {
  const out = tryGit([
    "-C",
    box.dir,
    "for-each-ref",
    "--format=%(refname)%00%(objectname)",
    namespaceFor(box),
  ]);
  if (!out) return [];
  return out
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      const [ref, sha] = line.split("\x00");
      return { ref, sha };
    });
}
