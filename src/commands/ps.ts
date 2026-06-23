import { parseArgs } from "node:util";
import { listProcesses } from "../lib/process.ts";

/** `rigd ps <box> [--json]` — show what's running on a box (status reconciled). */
export function runPs(argv: string[]): void {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: { json: { type: "boolean", default: false } },
  });

  const id = positionals[0];
  if (!id) throw new Error("Usage: rigd ps <box>");

  const processes = listProcesses(id);
  if (values.json) {
    console.log(JSON.stringify(processes, null, 2));
    return;
  }
  if (processes.length === 0) {
    console.log(`No processes on "${id}".`);
    return;
  }
  for (const proc of processes) {
    console.log(`${proc.id}\t${proc.status}\tpid ${proc.pid}\t${proc.command}`);
  }
}
