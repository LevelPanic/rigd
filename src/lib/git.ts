import { execFileSync } from "node:child_process";
import type { ExecFileSyncOptions } from "node:child_process";

/**
 * Run git with explicit args (never a shell string — no injection surface).
 * Returns trimmed stdout. Throws on non-zero exit.
 */
export function git(args: string[], opts: ExecFileSyncOptions = {}): string {
  const out = execFileSync("git", args, {
    encoding: "utf-8",
    stdio: ["ignore", "pipe", "pipe"],
    ...opts,
  });
  return (typeof out === "string" ? out : out.toString()).trim();
}

/** Same as `git`, but returns null instead of throwing (for best-effort calls). */
export function tryGit(args: string[], opts: ExecFileSyncOptions = {}): string | null {
  try {
    return git(args, opts);
  } catch {
    return null;
  }
}
