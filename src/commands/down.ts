import { parseArgs } from "node:util";
import { removeBox, boxCommitsAhead } from "../lib/box.ts";

/** `rigd down <box> [--force]` — remove a box's worktree and registry entry. */
export function runDown(argv: string[]): void {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: { force: { type: "boolean", default: false } },
  });

  const id = positionals[0];
  if (!id) throw new Error("Usage: rigd down <box> [--force]");

  const ahead = boxCommitsAhead(id);
  if (ahead > 0) {
    console.warn(
      `⚠ box "${id}" has ${ahead} commit(s) not in its base — removing the worktree drops easy access to them.`,
    );
  }
  removeBox(id, values.force);
  console.log(`✓ removed box "${id}"`);
}
