import { parseArgs } from "node:util";
import { commitInBox } from "../lib/vcs.ts";

/** `rigd commit <box> -m <msg> [--all] [--no-verify]` — commit on the box's detached HEAD. */
export function runCommit(argv: string[]): void {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      message: { type: "string", short: "m" },
      all: { type: "boolean", short: "a", default: false },
      "add-all": { type: "boolean", short: "A", default: false },
      "no-verify": { type: "boolean", default: false },
    },
  });

  const id = positionals[0];
  if (!id) {
    throw new Error("Usage: rigd commit <box> -m <msg> [--all] [--add-all] [--no-verify]");
  }
  if (!values.message) throw new Error("A commit message is required: -m <msg>");

  const { head, commits, untracked } = commitInBox(id, {
    message: values.message,
    all: values.all,
    addAll: values["add-all"],
    noVerify: values["no-verify"],
  });
  console.log(`✓ committed ${head.slice(0, 10)} in "${id}" (${commits.length} ahead of base)`);
  if (untracked > 0 && !values["add-all"]) {
    console.warn(
      `⚠ ${untracked} untracked file(s) not committed — \`--all\` skips new files; use \`--add-all\` to include them.`,
    );
  }
}
