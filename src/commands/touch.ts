import { parseArgs } from "node:util";
import { touchBranch } from "../lib/vcs.ts";

/**
 * `rigd touch <box> <branch> -m <msg> [-f <file>…] [--rm <file>…]` — patch any
 * origin branch via git plumbing: `-f` writes a box file's content onto the
 * branch, `--rm` deletes a file from it. No checkout: the box's HEAD never moves.
 */
export function runTouch(argv: string[]): void {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      message: { type: "string", short: "m" },
      file: { type: "string", short: "f", multiple: true },
      rm: { type: "string", multiple: true },
    },
  });

  const [id, branch] = positionals;
  if (!id || !branch) {
    throw new Error("Usage: rigd touch <box> <branch> -m <msg> [-f <file>…] [--rm <file>…]");
  }
  if (!values.message) throw new Error("A commit message is required: -m <msg>");
  const files = values.file ?? [];
  const removals = values.rm ?? [];
  if (files.length === 0 && removals.length === 0) {
    throw new Error("Give -f <file> to add/update and/or --rm <file> to delete.");
  }

  const { commit, overwrites, removed } = touchBranch(id, {
    branch,
    files,
    removals,
    message: values.message,
  });
  const parts = [files.length ? `${files.length} changed` : "", removed.length ? `${removed.length} removed` : ""].filter(Boolean);
  console.log(`✓ touched origin/${branch} → ${commit.slice(0, 10)} (${parts.join(", ")}, no checkout)`);
  if (overwrites.length > 0) {
    console.warn(
      `⚠ replaced existing (differing) content on "${branch}" for: ${overwrites.join(", ")} — touch sets file content, it does not merge.`,
    );
  }
}
