import { parseArgs } from "node:util";
import { listBoxes } from "../lib/box.ts";

/** `rigd ls [--json]` — list boxes with their base, head, and running process count. */
export function runLs(argv: string[]): void {
  const { values } = parseArgs({
    args: argv,
    options: { json: { type: "boolean", default: false } },
  });

  const boxes = listBoxes();
  if (values.json) {
    console.log(JSON.stringify(boxes, null, 2));
    return;
  }
  if (boxes.length === 0) {
    console.log("No boxes. Create one with `rigd up`.");
    return;
  }
  for (const box of boxes) {
    const running = box.processes.filter((proc) => proc.status === "running").length;
    console.log(
      `${box.id}\t${box.base} @ ${box.headCommit.slice(0, 10)}\t${running} running\t${box.dir}`,
    );
  }
}
