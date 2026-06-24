import { readFileSync, writeFileSync, existsSync, openSync, closeSync, renameSync, rmSync, statSync } from "node:fs";
import { registryPath } from "./paths.ts";
import { sleepSync } from "./sleep.ts";
import type { Registry, RigBox } from "../types.ts";

/** How long to wait for a held lock before giving up, and the poll cadence. */
const LOCK_TIMEOUT_MS = 5000;
const LOCK_POLL_MS = 50;
/** A lock older than this is treated as abandoned by a crashed process. */
const LOCK_STALE_MS = 15_000;

function emptyRegistry(): Registry {
  return { boxes: [] };
}

export function loadRegistry(): Registry {
  if (!existsSync(registryPath())) return emptyRegistry();
  try {
    return JSON.parse(readFileSync(registryPath(), "utf-8")) as Registry;
  } catch {
    // A corrupt registry shouldn't brick the tool — start fresh, the worktrees
    // on disk are the source of truth and can be re-reconciled later.
    return emptyRegistry();
  }
}

/**
 * Persist the registry **atomically**: write a temp file, then rename it over the
 * target. A rename is atomic on POSIX, so a concurrent reader sees the whole old
 * file or the whole new one — never a half-written, unparseable registry.
 */
export function saveRegistry(registry: Registry): void {
  const tmp = `${registryPath()}.tmp-${process.pid}`;
  writeFileSync(tmp, `${JSON.stringify(registry, null, 2)}\n`);
  renameSync(tmp, registryPath());
}

export function getBox(id: string): RigBox | undefined {
  return loadRegistry().boxes.find((box) => box.id === id);
}

export function upsertBox(box: RigBox): void {
  withLock(() => {
    const registry = loadRegistry(); // load INSIDE the lock so we never drop a sibling box's concurrent write
    const index = registry.boxes.findIndex((existing) => existing.id === box.id);
    if (index >= 0) {
      registry.boxes[index] = box;
    } else {
      registry.boxes.push(box);
    }
    saveRegistry(registry);
  });
}

export function deleteBox(id: string): void {
  withLock(() => {
    const registry = loadRegistry();
    registry.boxes = registry.boxes.filter((box) => box.id !== id);
    saveRegistry(registry);
  });
}

/**
 * Serialize registry mutations with a file lock so parallel boxes can't clobber
 * each other's entries (the load-modify-save would otherwise race — two commands
 * read the same registry, each saves, the second wins and drops the first's box).
 * The load happens inside the held lock, so each mutation sees the latest state.
 */
function withLock<T>(fn: () => T): T {
  const lockPath = `${registryPath()}.lock`;
  const fd = acquireLock(lockPath);
  try {
    return fn();
  } finally {
    closeSync(fd);
    rmSync(lockPath, { force: true });
  }
}

/** Exclusive-create the lock, retrying on contention and stealing a stale lock. */
function acquireLock(lockPath: string): number {
  const deadline = Date.now() + LOCK_TIMEOUT_MS;
  for (;;) {
    try {
      return openSync(lockPath, "wx"); // O_CREAT | O_EXCL — fails if already held
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      if (isStaleLock(lockPath)) {
        rmSync(lockPath, { force: true }); // a crashed holder left it — reclaim
        continue;
      }
      if (Date.now() >= deadline) {
        throw new Error(
          "Couldn't acquire the rigd registry lock — another rigd command is mid-write. Retry in a moment.",
        );
      }
      sleepSync(LOCK_POLL_MS);
    }
  }
}

function isStaleLock(lockPath: string): boolean {
  try {
    return Date.now() - statSync(lockPath).mtimeMs > LOCK_STALE_MS;
  } catch {
    return false; // vanished between checks — let the next openSync race for it
  }
}
