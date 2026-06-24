import { parseArgs } from "node:util";
import { runInBox } from "../lib/process.ts";

/**
 * `rigd run <box> [--timeout <s>] -- <cmd…>` — run a command in the box, wait,
 * print output, and exit with the command's exit code. `--timeout` kills a hang
 * (exit 124). `--json` returns {stdout,stderr,code,signal?,timedOut?}.
 */
export function runRun(argv: string[]): void {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      json: { type: "boolean", default: false },
      timeout: { type: "string" },
    },
  });

  const [id, ...command] = positionals;
  if (!id || command.length === 0) {
    throw new Error("Usage: rigd run <box> [--timeout <s>] -- <cmd…>");
  }

  const result = runInBox(id, command, { timeoutMs: parseTimeoutMs(values.timeout) });
  if (values.json) {
    console.log(JSON.stringify(result));
  } else {
    if (result.stdout) process.stdout.write(result.stdout);
    if (result.stderr) process.stderr.write(result.stderr);
    if (result.timedOut) {
      process.stderr.write(`\n✗ timed out after ${values.timeout}s — killed (exit ${result.code})\n`);
    } else if (result.signal) {
      process.stderr.write(`\n✗ killed by ${result.signal} (exit ${result.code})\n`);
    }
  }
  process.exitCode = result.code;
}

/** Parse `--timeout <seconds>` to ms; rejects non-positive/garbage values. */
function parseTimeoutMs(raw: string | undefined): number | undefined {
  if (raw === undefined) return undefined;
  const seconds = Number(raw);
  if (!Number.isFinite(seconds) || seconds <= 0) {
    throw new Error(`--timeout must be a positive number of seconds, got "${raw}".`);
  }
  return Math.round(seconds * 1000);
}
