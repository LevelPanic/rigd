#!/usr/bin/env node
import { runUp } from "./commands/up.ts";
import { runLs } from "./commands/ls.ts";
import { runDown } from "./commands/down.ts";
import { runSync } from "./commands/sync.ts";
import { runCheckout } from "./commands/checkout.ts";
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
  // Next slices — scaffolded so the surface is visible.
  run: () => notYet("run"),
  spawn: () => notYet("spawn"),
  ps: () => notYet("ps"),
  logs: () => notYet("logs"),
  stop: () => notYet("stop"),
  commits: () => notYet("commits"),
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

Processes (coming next)
  run | spawn | ps | logs | stop           Run & manage commands inside a box

Git
  commits <box>                            Show the box's loose (detached) commits
  touch <box> <branch> ...                 Patch any origin branch, no checkout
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
