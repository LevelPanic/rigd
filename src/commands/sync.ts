import { parseArgs } from "node:util";
import { syncBox } from "../lib/box.ts";

/** `rigd sync <box> [--force]` — fetch + detached-reset the box to its base. */
export function runSync(argv: string[]): void {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: { force: { type: "boolean", default: false } },
  });

  const id = positionals[0];
  if (!id) throw new Error("Usage: rigd sync <box> [--force]");
  const head = syncBox(id, values.force);
  console.log(`✓ synced "${id}" → ${head.slice(0, 10)}`);
}
