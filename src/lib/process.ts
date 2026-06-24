import { spawn, spawnSync, execFileSync } from "node:child_process";
import { openSync, closeSync } from "node:fs";
import { constants as osConstants } from "node:os";
import { join } from "node:path";
import { logsDir } from "./paths.ts";
import { sleepSync } from "./sleep.ts";
import { requireBox } from "./box.ts";
import { upsertBox } from "./registry.ts";
import type { RigBox, RigProcess } from "../types.ts";

/** Captured result of a foreground `run`. */
export interface RunResult {
  stdout: string;
  stderr: string;
  code: number;
  /** Set when the command was killed by a signal (e.g. "SIGTERM"). */
  signal?: string;
  /** True when the command exceeded `--timeout` and was killed. */
  timedOut?: boolean;
}

/** Exit code for a command killed by `--timeout` (GNU `timeout` convention). */
const TIMEOUT_EXIT_CODE = 124;

/** Buffer cap for captured output (test suites can be chatty). */
const MAX_OUTPUT_BYTES = 50 * 1024 * 1024;

/** How long to wait for SIGTERM before escalating to SIGKILL, and poll cadence. */
const STOP_GRACE_MS = 2000;
const STOP_KILL_WAIT_MS = 500;
const STOP_POLL_MS = 100;

/**
 * Slack between a process's recorded `startedAt` and the OS-reported start time.
 * `startedAt` is stamped just after spawn and `ps lstart` has 1s granularity, so
 * a genuine match is within ~1–2s; a reused pid differs by far more.
 */
const PID_REUSE_TOLERANCE_MS = 5000;

/**
 * Run a command in the box, wait, and return its captured output. For short
 * commands an agent needs the result of — tests, typecheck, git, scripts.
 */
export function runInBox(id: string, command: string[], options: RunOptions = {}): RunResult {
  const box = requireBox(id);
  assertCommand(command);
  const result = spawnSync(command[0], command.slice(1), {
    cwd: box.dir,
    encoding: "utf-8",
    env: process.env,
    maxBuffer: MAX_OUTPUT_BYTES,
    timeout: options.timeoutMs, // undefined = no limit
    killSignal: "SIGKILL", // only applied if the timeout fires
  });
  const timedOut = (result.error as NodeJS.ErrnoException | undefined)?.code === "ETIMEDOUT";
  if (result.error && !timedOut) throw result.error; // a real spawn failure (ENOENT, …)
  return {
    stdout: result.stdout ?? "",
    stderr: result.stderr ?? "",
    code: timedOut ? TIMEOUT_EXIT_CODE : exitCodeOf(result.status, result.signal),
    signal: result.signal ?? undefined,
    timedOut: timedOut || undefined,
  };
}

/** Options for a foreground `run`. */
export interface RunOptions {
  /** Kill the command (SIGKILL) after this many ms; omit for no limit. */
  timeoutMs?: number;
}

/**
 * The command's true exit code. A process killed by a signal has `status: null`
 * (with `signal` set) — treating that as 0 makes a killed/OOM'd test look green.
 * Shell convention: a signal death is `128 + signum`.
 */
function exitCodeOf(status: number | null, signal: NodeJS.Signals | null): number {
  if (status !== null) return status;
  if (signal) {
    const num = osConstants.signals[signal];
    return num ? 128 + num : 1;
  }
  return 1; // no status and no signal: an abnormal exit, not a success
}

/**
 * Start a long-running command in the background and track it on the box.
 * The child is detached (its own process group) + unref'd so it outlives the
 * rigd invocation; its output streams to a per-process log file.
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
  // A launch failure (e.g. ENOENT) is delivered as an async 'error' event, not
  // a throw. Swallow it so it can't crash the process as "unhandled"; we detect
  // the failure synchronously via the undefined pid just below.
  child.on("error", () => {});
  child.unref(); // let rigd exit while the detached child keeps running
  closeSync(fd); // the child holds its own dup; release the parent's copy

  // A missing/non-executable command fails async (no throw) and leaves pid
  // undefined — surface it instead of recording a phantom "running" process.
  if (child.pid === undefined) {
    throw new Error(
      `Failed to start "${command.join(" ")}" in box "${box.id}" — command not found or not executable?`,
    );
  }

  const proc: RigProcess = {
    id: procId,
    pid: child.pid,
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

/**
 * Stop a process: signal its whole group, escalate SIGTERM→SIGKILL, and only
 * mark it exited once it's actually gone. Returns whether it stopped.
 */
export function stopProcess(id: string, procId: string): boolean {
  const box = requireBox(id);
  const proc = findProcess(box, procId);

  if (isOurProcess(proc)) {
    signalTree(proc.pid, "SIGTERM");
    if (!waitForGone(proc, STOP_GRACE_MS)) {
      signalTree(proc.pid, "SIGKILL");
      waitForGone(proc, STOP_KILL_WAIT_MS);
    }
  }

  const stopped = !isOurProcess(proc);
  const processes = box.processes.map((existing) =>
    existing.id === procId
      ? { ...existing, status: stopped ? ("exited" as const) : ("running" as const) }
      : existing,
  );
  upsertBox({ ...box, processes });
  return stopped;
}

export function getProcess(id: string, procId: string): RigProcess {
  return findProcess(requireBox(id), procId);
}

/** A process is "running" only if a live process with our pid is genuinely ours. */
function reconcile(proc: RigProcess): RigProcess {
  if (proc.status === "exited") return proc;
  return isOurProcess(proc) ? proc : { ...proc, status: "exited" };
}

function findProcess(box: RigBox, procId: string): RigProcess {
  const proc = box.processes.find((existing) => existing.id === procId);
  if (!proc) throw new Error(`No process "${procId}" on box "${box.id}". See \`rigd ps ${box.id}\`.`);
  return proc;
}

/**
 * True only when our pid is alive AND its OS start time matches what we
 * recorded — so a reused pid (a different process that inherited the number)
 * is never mistaken for ours, and never signalled by `stop`.
 */
function isOurProcess(proc: RigProcess): boolean {
  if (!isAlive(proc.pid)) return false;
  const osStart = osStartTimeMs(proc.pid);
  if (osStart === null) return false;
  return Math.abs(osStart - Date.parse(proc.startedAt)) <= PID_REUSE_TOLERANCE_MS;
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

/** OS-reported start time (epoch ms) of a pid, or null if it isn't running. */
function osStartTimeMs(pid: number): number | null {
  try {
    const out = execFileSync("ps", ["-o", "lstart=", "-p", String(pid)], {
      encoding: "utf-8",
    }).trim();
    const parsed = Date.parse(out);
    return Number.isNaN(parsed) ? null : parsed;
  } catch {
    return null;
  }
}

/** Signal the process group (negative pid); fall back to the single pid. */
function signalTree(pid: number, sig: "SIGTERM" | "SIGKILL"): void {
  try {
    process.kill(-pid, sig);
  } catch {
    try {
      process.kill(pid, sig);
    } catch {
      // Already gone — nothing to signal.
    }
  }
}

/** Poll until the process is no longer ours (gone), or the timeout elapses. */
function waitForGone(proc: RigProcess, timeoutMs: number): boolean {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!isOurProcess(proc)) return true;
    sleepSync(STOP_POLL_MS);
  }
  return !isOurProcess(proc);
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
