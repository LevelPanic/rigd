import { parseArgs } from "node:util";
import { spawnInBox } from "../lib/process.ts";

/**
 * `rigd spawn <box> -- <cmd…>` — start a long-running command in the background
 * (dev server, watcher) and track it on the box.
 */
export function runSpawn(argv: string[]): void {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: { json: { type: "boolean", default: false } },
  });

  const [id, ...command] = positionals;
  if (!id || command.length === 0) {
    throw new Error("Usage: rigd spawn <box> -- <cmd…>");
  }

  const proc = spawnInBox(id, command);
  if (values.json) {
    console.log(JSON.stringify(proc, null, 2));
    return;
  }
  console.log(`✓ started ${proc.id} (pid ${proc.pid}) in "${id}"`);
  console.log(`  ${proc.command}`);
  console.log(`  logs: rigd logs ${id} ${proc.id} -f`);
}
