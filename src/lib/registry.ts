import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { registryPath } from "./paths.ts";
import type { Registry, RigBox } from "../types.ts";

function emptyRegistry(): Registry {
  return { boxes: [] };
}

export function loadRegistry(): Registry {
  if (!existsSync(registryPath())) return emptyRegistry();
  try {
    return JSON.parse(readFileSync(registryPath(), "utf-8")) as Registry;
  } catch {
    // A corrupt registry shouldn't brick the tool — start fresh, the worktrees
    // on disk are the source of truth and can be re-reconciled later.
    return emptyRegistry();
  }
}

export function saveRegistry(registry: Registry): void {
  writeFileSync(registryPath(), `${JSON.stringify(registry, null, 2)}\n`);
}

export function getBox(id: string): RigBox | undefined {
  return loadRegistry().boxes.find((box) => box.id === id);
}

export function upsertBox(box: RigBox): void {
  const registry = loadRegistry();
  const index = registry.boxes.findIndex((existing) => existing.id === box.id);
  if (index >= 0) {
    registry.boxes[index] = box;
  } else {
    registry.boxes.push(box);
  }
  saveRegistry(registry);
}

export function deleteBox(id: string): void {
  const registry = loadRegistry();
  registry.boxes = registry.boxes.filter((box) => box.id !== id);
  saveRegistry(registry);
}
