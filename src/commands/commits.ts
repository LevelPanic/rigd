import { parseArgs } from "node:util";
import { listLooseCommits } from "../lib/vcs.ts";

/** `rigd commits <box> [--json]` — the box's commits ahead of its base. */
export function runCommits(argv: string[]): void {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: { json: { type: "boolean", default: false } },
  });

  const id = positionals[0];
  if (!id) throw new Error("Usage: rigd commits <box>");

  const commits = listLooseCommits(id);
  if (values.json) {
    console.log(JSON.stringify(commits, null, 2));
    return;
  }
  if (commits.length === 0) {
    console.log(`No commits ahead of base in "${id}".`);
    return;
  }
  for (const commit of commits) {
    console.log(`${commit.sha.slice(0, 10)}\t${commit.message}`);
  }
  console.log(`\n${commits.length} commit(s), protected by ${commits[0].ref}`);
}
