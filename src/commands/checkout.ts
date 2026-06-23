import { parseArgs } from "node:util";
import { checkoutBox } from "../lib/box.ts";

/**
 * `rigd checkout <box> <ref> [--force]` — switch what a box tracks (detached).
 * `<ref>` is any branch/tag/sha, e.g. `origin/feature-x` or `origin/main`.
 */
export function runCheckout(argv: string[]): void {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: { force: { type: "boolean", default: false } },
  });

  const [id, ref] = positionals;
  if (!id || !ref) throw new Error("Usage: rigd checkout <box> <ref> [--force]");
  const head = checkoutBox(id, ref, values.force);
  console.log(`✓ "${id}" → ${ref} @ ${head.slice(0, 10)} (detached)`);
}
