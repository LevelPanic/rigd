import { homedir } from "node:os";
import { join } from "node:path";
import { mkdirSync } from "node:fs";

/** Root for all rigd state. Override with RIGD_HOME (handy for tests). */
const RIGD_HOME = process.env.RIGD_HOME ?? join(homedir(), ".rigd");

export function rigdHome(): string {
  mkdirSync(RIGD_HOME, { recursive: true });
  return RIGD_HOME;
}

export function boxesDir(): string {
  const dir = join(rigdHome(), "boxes");
  mkdirSync(dir, { recursive: true });
  return dir;
}

export function boxDir(id: string): string {
  return join(boxesDir(), id);
}

export function registryPath(): string {
  return join(rigdHome(), "registry.json");
}

export function logsDir(boxId: string): string {
  const dir = join(rigdHome(), "logs", boxId);
  mkdirSync(dir, { recursive: true });
  return dir;
}
