import { parseArgs } from "node:util";
import { runInBox } from "../lib/process.ts";

/**
 * `rigd run <box> -- <cmd…>` — run a command in the box, wait, print output,
 * and exit with the command's exit code. `--json` returns {stdout,stderr,code}.
 */
export function runRun(argv: string[]): void {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: { json: { type: "boolean", default: false } },
  });

  const [id, ...command] = positionals;
  if (!id || command.length === 0) {
    throw new Error("Usage: rigd run <box> -- <cmd…>");
  }

  const result = runInBox(id, command);
  if (values.json) {
    console.log(JSON.stringify(result));
  } else {
    if (result.stdout) process.stdout.write(result.stdout);
    if (result.stderr) process.stderr.write(result.stderr);
    if (result.signal) process.stderr.write(`\n✗ killed by ${result.signal} (exit ${result.code})\n`);
  }
  process.exitCode = result.code;
}
