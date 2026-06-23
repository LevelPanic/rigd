#!/usr/bin/env node
import { runUp } from "./commands/up.ts";
import { runLs } from "./commands/ls.ts";
import { runDown } from "./commands/down.ts";
import { runSync } from "./commands/sync.ts";
import { runCheckout } from "./commands/checkout.ts";
import { runRun } from "./commands/run.ts";
import { runSpawn } from "./commands/spawn.ts";
import { runPs } from "./commands/ps.ts";
import { runLogs } from "./commands/logs.ts";
import { runStop } from "./commands/stop.ts";
import { runCommit } from "./commands/commit.ts";
import { runPush } from "./commands/push.ts";
import { runCommits } from "./commands/commits.ts";
import { notYet } from "./commands/stub.ts";

type Handler = (argv: string[]) => void | Promise<void>;

const COMMANDS: Record<string, Handler> = {
  up: runUp,
  ls: runLs,
  list: runLs,
  down: runDown,
  rm: runDown,
  sync: runSync,
  checkout: runCheckout,
  co: runCheckout,
  run: runRun,
  spawn: runSpawn,
  ps: runPs,
  logs: runLogs,
  stop: runStop,
  commit: runCommit,
  push: runPush,
  commits: runCommits,
  // Next slice — scaffolded so the surface is visible.
  touch: () => notYet("touch"),
};

const HELP = `rigd — detached sandboxes for AI agents

Usage: rigd <command> [options]

Boxes
  up [repo] [--base <ref>] [--name <id>]   Create a detached box (deps symlinked)
  ls [--json]                              List boxes
  checkout <box> <ref> [--force]           Switch what a box tracks (detached)
  sync <box> [--force]                     Fetch + reset the box to its base
  down <box> [--force]                     Remove a box

Processes
  run <box> -- <cmd…>                      Run a command, wait, return output
  spawn <box> -- <cmd…>                    Start a long-running process (logged)
  ps <box>                                 Show what's running on a box
  logs <box> <proc> [-f]                   Print/follow a process's output
  stop <box> <proc>                        Stop a process

Git
  commit <box> -m <msg> [--all]            Commit on the box's detached HEAD
  push <box> --branch <name> [--pr]        Push HEAD straight to a remote branch
  commits <box>                            Show the box's commits ahead of base
  touch <box> <branch> ...                 Patch any origin branch, no checkout (next)
`;

async function main(): Promise<void> {
  const [, , command, ...rest] = process.argv;

  if (!command || command === "help" || command === "-h" || command === "--help") {
    console.log(HELP);
    return;
  }

  const handler = COMMANDS[command];
  if (!handler) {
    console.error(`Unknown command: ${command}\n`);
    console.log(HELP);
    process.exitCode = 1;
    return;
  }

  try {
    await handler(rest);
  } catch (error) {
    console.error(`✗ ${(error as Error).message}`);
    process.exitCode = 1;
  }
}

void main();
