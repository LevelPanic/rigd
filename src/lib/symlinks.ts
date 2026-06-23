import { existsSync, symlinkSync, mkdirSync, readdirSync } from "node:fs";
import { join, dirname } from "node:path";

/**
 * Why symlink instead of install: a box is a git worktree, so `node_modules`
 * (gitignored) isn't populated. Linking the source repo's already-installed
 * deps makes the box usable instantly — tests, typecheck, and git hooks all
 * resolve their tooling — with zero `install` cost.
 */
const ROOT_LINKS = ["node_modules", ".env", ".env.local"] as const;
const WORKSPACE_DIRS = ["apps", "packages"] as const;

/** Symlink dependency + env dirs from the source repo into a box. Returns what was linked. */
export function linkInto(repoRoot: string, boxPath: string): string[] {
  const linked: string[] = [];
  for (const rel of collectLinkTargets(repoRoot)) {
    if (linkOne(repoRoot, boxPath, rel)) linked.push(rel);
  }
  return linked;
}

/** Root deps/env + each `apps/*` and `packages/*` that has its own node_modules. */
function collectLinkTargets(repoRoot: string): string[] {
  const targets: string[] = [...ROOT_LINKS];
  for (const workspace of WORKSPACE_DIRS) {
    const base = join(repoRoot, workspace);
    if (!existsSync(base)) continue;
    for (const entry of readdirSync(base, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      if (existsSync(join(base, entry.name, "node_modules"))) {
        targets.push(join(workspace, entry.name, "node_modules"));
      }
    }
  }
  return targets;
}

/** Link one relative path; skip if the source is missing or the target exists. */
function linkOne(repoRoot: string, boxPath: string, rel: string): boolean {
  const source = join(repoRoot, rel);
  const target = join(boxPath, rel);
  if (!existsSync(source) || existsSync(target)) return false;
  mkdirSync(dirname(target), { recursive: true });
  try {
    symlinkSync(source, target);
    return true;
  } catch {
    return false;
  }
}
