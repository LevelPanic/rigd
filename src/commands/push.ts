import { parseArgs } from "node:util";
import { execFileSync } from "node:child_process";
import { pushBox } from "../lib/vcs.ts";
import { requireBox } from "../lib/box.ts";

/**
 * `rigd push <box> --branch <name> [--force] [--expect <sha>] [--pr]` — push the
 * box's detached HEAD straight to `origin/<name>`. `--force` uses
 * `--force-with-lease`; `--expect` supplies the seen tip for a branch this box
 * didn't push (e.g. a rebased PR branch picked up later).
 */
export function runPush(argv: string[]): void {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      branch: { type: "string", short: "b" },
      force: { type: "boolean", default: false },
      expect: { type: "string" },
      pr: { type: "boolean", default: false },
    },
  });

  const id = positionals[0];
  if (!id) throw new Error("Usage: rigd push <box> --branch <name> [--force] [--expect <sha>] [--pr]");
  if (!values.branch) throw new Error("A target branch is required: --branch <name>");
  if (values.expect && !values.force) {
    throw new Error("--expect only applies with --force (it sets the force-with-lease baseline).");
  }

  const { branch, head } = pushBox(id, {
    branch: values.branch,
    force: values.force,
    expect: values.expect,
  });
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
