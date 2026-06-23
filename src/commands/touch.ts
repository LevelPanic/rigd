import { parseArgs } from "node:util";
import { touchBranch } from "../lib/vcs.ts";

/**
 * `rigd touch <box> <branch> -m <msg> -f <file> [-f <file>…]` — patch any origin
 * branch with the given files (taken from the box), via git plumbing. No
 * checkout: the box's HEAD never moves.
 */
export function runTouch(argv: string[]): void {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      message: { type: "string", short: "m" },
      file: { type: "string", short: "f", multiple: true },
    },
  });

  const [id, branch] = positionals;
  if (!id || !branch) {
    throw new Error("Usage: rigd touch <box> <branch> -m <msg> -f <file> [-f <file>…]");
  }
  if (!values.message) throw new Error("A commit message is required: -m <msg>");
  const files = values.file ?? [];
  if (files.length === 0) throw new Error("At least one file is required: -f <file>");

  const { commit, overwrites } = touchBranch(id, { branch, files, message: values.message });
  console.log(`✓ touched origin/${branch} → ${commit.slice(0, 10)} (${files.length} file(s), no checkout)`);
  if (overwrites.length > 0) {
    console.warn(
      `⚠ replaced existing (differing) content on "${branch}" for: ${overwrites.join(", ")} — touch sets file content, it does not merge.`,
    );
  }
}
