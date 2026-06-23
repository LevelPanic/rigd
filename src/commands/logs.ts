import { parseArgs } from "node:util";
import { readFileSync, existsSync } from "node:fs";
import { spawn } from "node:child_process";
import { getProcess } from "../lib/process.ts";

const DEFAULT_LINES = 50;

/** `rigd logs <box> <proc> [-f] [-n <lines>]` — print (or follow) a process's output. */
export function runLogs(argv: string[]): void {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      follow: { type: "boolean", short: "f", default: false },
      lines: { type: "string", short: "n" },
    },
  });

  const [id, procId] = positionals;
  if (!id || !procId) throw new Error("Usage: rigd logs <box> <proc> [-f] [-n <lines>]");

  const proc = getProcess(id, procId);
  if (!existsSync(proc.logFile)) {
    console.log("(no output yet)");
    return;
  }

  if (values.follow) {
    // Hand off to `tail -f`; inherits stdio so it streams until interrupted.
    spawn("tail", ["-f", proc.logFile], { stdio: "inherit" });
    return;
  }

  const lineCount = values.lines ? Number.parseInt(values.lines, 10) : DEFAULT_LINES;
  const lines = readFileSync(proc.logFile, "utf-8").split("\n");
  console.log(lines.slice(-(lineCount + 1)).join("\n"));
}
