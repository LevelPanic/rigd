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
