import { parseArgs } from "node:util";
import { removeBox } from "../lib/box.ts";

/** `rigd down <box> [--force]` — remove a box; clean pushed recovery refs, keep unpushed. */
export function runDown(argv: string[]): void {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: { force: { type: "boolean", default: false } },
  });

  const id = positionals[0];
  if (!id) throw new Error("Usage: rigd down <box> [--force]");

  const kept = removeBox(id, values.force);
  console.log(`✓ removed box "${id}"`);
  if (kept.length > 0) {
    console.warn(
      `⚠ kept ${kept.length} recovery ref(s) holding UNPUSHED work (not lost): ${kept.join(", ")}`,
    );
  }
}
