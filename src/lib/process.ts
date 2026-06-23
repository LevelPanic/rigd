import { spawn, spawnSync } from "node:child_process";
import { openSync } from "node:fs";
import { join } from "node:path";
import { logsDir } from "./paths.ts";
import { requireBox } from "./box.ts";
import { upsertBox } from "./registry.ts";
import type { RigBox, RigProcess } from "../types.ts";

/** Captured result of a foreground `run`. */
export interface RunResult {
  stdout: string;
  stderr: string;
  code: number;
}

/** Buffer cap for captured output (test suites can be chatty). */
const MAX_OUTPUT_BYTES = 50 * 1024 * 1024;

/**
 * Run a command in the box, wait, and return its captured output. For short
 * commands an agent needs the result of — tests, typecheck, git, scripts.
 */
export function runInBox(id: string, command: string[]): RunResult {
  const box = requireBox(id);
  assertCommand(command);
  const result = spawnSync(command[0], command.slice(1), {
    cwd: box.dir,
    encoding: "utf-8",
    env: process.env,
    maxBuffer: MAX_OUTPUT_BYTES,
  });
  if (result.error) throw result.error;
  return {
    stdout: result.stdout ?? "",
    stderr: result.stderr ?? "",
    code: result.status ?? 0,
  };
}

/**
 * Start a long-running command in the background and track it on the box.
 * The child is detached + unref'd so it outlives the rigd invocation; its
 * output streams to a per-process log file.
 */
export function spawnInBox(id: string, command: string[]): RigProcess {
  const box = requireBox(id);
  assertCommand(command);
  const procId = nextProcessId(box);
  const logFile = join(logsDir(box.id), `${procId}.log`);
  const fd = openSync(logFile, "a");
  const child = spawn(command[0], command.slice(1), {
    cwd: box.dir,
    detached: true,
    stdio: ["ignore", fd, fd],
    env: process.env,
  });
  child.unref();

  const proc: RigProcess = {
    id: procId,
    pid: child.pid ?? -1,
    command: command.join(" "),
    status: "running",
    startedAt: new Date().toISOString(),
    logFile,
  };
  upsertBox({ ...box, processes: [...box.processes, proc] });
  return proc;
}

/** List a box's processes with live status reconciled from the OS. */
export function listProcesses(id: string): RigProcess[] {
  const box = requireBox(id);
  const reconciled = box.processes.map((proc) => reconcile(proc));
  upsertBox({ ...box, processes: reconciled });
  return reconciled;
}

/** Send SIGTERM to a running process and mark it exited. */
export function stopProcess(id: string, procId: string): void {
  const box = requireBox(id);
  const proc = findProcess(box, procId);
  if (isAlive(proc.pid)) {
    try {
      process.kill(proc.pid, "SIGTERM");
    } catch {
      // Already gone between the check and the signal — fine, mark exited below.
    }
  }
  const processes = box.processes.map((existing) =>
    existing.id === procId ? { ...existing, status: "exited" as const } : existing,
  );
  upsertBox({ ...box, processes });
}

export function getProcess(id: string, procId: string): RigProcess {
  return findProcess(requireBox(id), procId);
}

function reconcile(proc: RigProcess): RigProcess {
  if (proc.status === "exited") return proc;
  return isAlive(proc.pid) ? proc : { ...proc, status: "exited" };
}

function findProcess(box: RigBox, procId: string): RigProcess {
  const proc = box.processes.find((existing) => existing.id === procId);
  if (!proc) throw new Error(`No process "${procId}" on box "${box.id}". See \`rigd ps ${box.id}\`.`);
  return proc;
}

/** Signal 0 probes liveness without affecting the process. */
function isAlive(pid: number): boolean {
  if (pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function nextProcessId(box: RigBox): string {
  const used = new Set(box.processes.map((proc) => proc.id));
  let n = 1;
  while (used.has(`p${n}`)) n += 1;
  return `p${n}`;
}

function assertCommand(command: string[]): void {
  if (command.length === 0) {
    throw new Error("No command given. Use: rigd <run|spawn> <box> -- <cmd…>");
  }
}
