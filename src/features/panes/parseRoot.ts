import type { PaneNode } from "./model";

export function parseRoot(rootJson: string | null | undefined): PaneNode | null {
  if (!rootJson) return null;
  try {
    return JSON.parse(rootJson) as PaneNode;
  } catch {
    return null;
  }
}
