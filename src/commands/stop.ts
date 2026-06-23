import { parseArgs } from "node:util";
import { stopProcess } from "../lib/process.ts";

/** `rigd stop <box> <proc>` — SIGTERM a running process and mark it exited. */
export function runStop(argv: string[]): void {
  const { positionals } = parseArgs({ args: argv, allowPositionals: true });

  const [id, procId] = positionals;
  if (!id || !procId) throw new Error("Usage: rigd stop <box> <proc>");

  const stopped = stopProcess(id, procId);
  if (stopped) {
    console.log(`✓ stopped ${procId} on "${id}"`);
  } else {
    console.warn(`⚠ ${procId} on "${id}" did not stop (still alive after SIGKILL).`);
    process.exitCode = 1;
  }
}
