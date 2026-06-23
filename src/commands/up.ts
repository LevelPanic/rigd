import { parseArgs } from "node:util";
import { createBox } from "../lib/box.ts";

/** `rigd up [repo] [--base <ref>] [--name <id>] [--json]` — create a detached box. */
export function runUp(argv: string[]): void {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      base: { type: "string" },
      name: { type: "string" },
      json: { type: "boolean", default: false },
    },
  });

  const sourceRepo = positionals[0] ?? process.cwd();
  const { box, linked } = createBox({
    sourceRepo,
    base: values.base,
    name: values.name,
  });

  if (values.json) {
    console.log(JSON.stringify({ ...box, linked }, null, 2));
    return;
  }
  console.log(`✓ box "${box.id}" ready`);
  console.log(`  path:   ${box.dir}`);
  console.log(`  base:   ${box.base} @ ${box.headCommit.slice(0, 10)} (detached)`);
  console.log(`  linked: ${linked.length ? linked.join(", ") : "nothing"}`);
}
