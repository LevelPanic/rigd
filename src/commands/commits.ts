import { parseArgs } from "node:util";
import { commitsView } from "../lib/vcs.ts";

/**
 * `rigd commits <box> [--json]` — the box's commits ahead of base, plus any
 * abandoned lineages still held by recovery refs (so saved work stays visible).
 */
export function runCommits(argv: string[]): void {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: { json: { type: "boolean", default: false } },
  });

  const id = positionals[0];
  if (!id) throw new Error("Usage: rigd commits <box>");

  const view = commitsView(id);
  if (values.json) {
    console.log(JSON.stringify(view, null, 2));
    return;
  }
  if (view.ahead.length === 0 && view.recovered.length === 0) {
    console.log(`No commits ahead of base in "${id}", and nothing in recovery.`);
    return;
  }
  if (view.ahead.length > 0) {
    console.log("Ahead of base:");
    for (const commit of view.ahead) {
      const tag = commit.pushed ? "[pushed]" : "[local] ";
      console.log(`  ${tag} ${commit.sha.slice(0, 10)}  ${commit.message}`);
    }
  }
  if (view.recovered.length > 0) {
    console.log("\nRecovered (detached) lineages — saved by recovery refs:");
    for (const entry of view.recovered) {
      console.log(`  ${entry.sha.slice(0, 10)}  ${entry.message}  (${entry.ref})`);
    }
  }
}
