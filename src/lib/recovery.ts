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
  tryGit(["-C", box.dir, "update-ref", `${namespaceFor(box)}/head`, head]);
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
  tryGit(["-C", box.dir, "update-ref", ref, head]);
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
 */
export function pruneSafeRecoveryRefs(box: RigBox): string[] {
  const kept: string[] = [];
  for (const { ref, sha } of listRecoveryRefs(box)) {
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
