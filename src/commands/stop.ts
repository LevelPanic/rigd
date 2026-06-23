import { parseArgs } from "node:util";
import { stopProcess } from "../lib/process.ts";

/** `rigd stop <box> <proc>` — SIGTERM a running process and mark it exited. */
export function runStop(argv: string[]): void {
  const { positionals } = parseArgs({ args: argv, allowPositionals: true });

  const [id, procId] = positionals;
  if (!id || !procId) throw new Error("Usage: rigd stop <box> <proc>");

  stopProcess(id, procId);
  console.log(`✓ stopped ${procId} on "${id}"`);
}
