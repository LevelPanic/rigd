import { execFileSync } from "node:child_process";
import type { ExecFileSyncOptions } from "node:child_process";

/**
 * Run git with explicit args (never a shell string — no injection surface).
 * Returns trimmed stdout. On failure, throws with git's own stderr so callers
 * (and users) see the real reason, not a generic "Command failed".
 */
export function git(args: string[], opts: ExecFileSyncOptions = {}): string {
  try {
    const out = execFileSync("git", args, {
      encoding: "utf-8",
      stdio: ["ignore", "pipe", "pipe"],
      ...opts,
    });
    return (typeof out === "string" ? out : out.toString()).trim();
  } catch (error) {
    throw new Error(gitErrorMessage(error));
  }
}

/** Same as `git`, but returns null instead of throwing (for best-effort calls). */
export function tryGit(args: string[], opts: ExecFileSyncOptions = {}): string | null {
  try {
    return git(args, opts);
  } catch {
    return null;
  }
}

/**
 * Fetch one branch from origin into its remote-tracking ref using an **explicit
 * refspec**. A bare `git fetch origin <branch>` only writes `FETCH_HEAD`, so in a
 * single-branch clone `refs/remotes/origin/<branch>` is never updated — readers
 * that `rev-parse refs/remotes/origin/<branch>` then wrongly see "not found".
 * The explicit refspec (and leading `+`) always lands the tracking ref.
 *
 * `required: true` throws when the fetch fails (sync/touch need freshness);
 * otherwise it's best-effort (an offline `up`/`checkout` falls back to local refs).
 */
export function fetchRemoteBranch(
  dir: string,
  branch: string,
  options: { required?: boolean } = {},
): void {
  const refspec = `+refs/heads/${branch}:refs/remotes/origin/${branch}`;
  const args = ["-C", dir, "fetch", "origin", refspec];
  if (options.required) git(args);
  else tryGit(args);
}

/**
 * The remote's default branch name (`main`, `master`, `develop`, …) or null if
 * undeterminable. Prefers the locally-known `origin/HEAD`; falls back to asking
 * the remote (`ls-remote --symref`) so a non-`main` default is still detected.
 * Shared by box creation (the default base) and push/touch protection.
 */
export function remoteDefaultBranch(dir: string): string | null {
  const local = tryGit(["-C", dir, "symbolic-ref", "--quiet", "refs/remotes/origin/HEAD"]);
  if (local) return local.replace(/^refs\/remotes\/origin\//, "");
  const remote = tryGit(["-C", dir, "ls-remote", "--symref", "origin", "HEAD"]);
  const match = remote?.match(/^ref:\s+refs\/heads\/(\S+)\s+HEAD/m);
  return match ? match[1] : null;
}

function gitErrorMessage(error: unknown): string {
  const detail = error as { stderr?: unknown; message?: string };
  const stderr =
    typeof detail.stderr === "string"
      ? detail.stderr
      : detail.stderr instanceof Buffer
        ? detail.stderr.toString()
        : "";
  return stderr.trim() || detail.message || "git command failed";
}
