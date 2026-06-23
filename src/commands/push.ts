import { parseArgs } from "node:util";
import { execFileSync } from "node:child_process";
import { pushBox } from "../lib/vcs.ts";
import { requireBox } from "../lib/box.ts";

/**
 * `rigd push <box> --branch <name> [--force] [--pr]` — push the box's detached
 * HEAD straight to `origin/<name>`. `--force` uses `--force-with-lease`.
 */
export function runPush(argv: string[]): void {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      branch: { type: "string", short: "b" },
      force: { type: "boolean", default: false },
      pr: { type: "boolean", default: false },
    },
  });

  const id = positionals[0];
  if (!id) throw new Error("Usage: rigd push <box> --branch <name> [--force] [--pr]");
  if (!values.branch) throw new Error("A target branch is required: --branch <name>");

  const { branch, head } = pushBox(id, { branch: values.branch, force: values.force });
  console.log(`✓ pushed ${head.slice(0, 10)} → origin/${branch}`);
  if (values.pr) openPullRequest(id, branch);
}

/** Best-effort PR via `gh`, run from the box; push already succeeded regardless. */
function openPullRequest(id: string, branch: string): void {
  const box = requireBox(id);
  try {
    const out = execFileSync("gh", ["pr", "create", "--head", branch, "--fill"], {
      cwd: box.dir,
      encoding: "utf-8",
    });
    console.log(out.trim());
  } catch (error) {
    console.warn(`⚠ pushed, but --pr failed: ${(error as Error).message}`);
  }
}
