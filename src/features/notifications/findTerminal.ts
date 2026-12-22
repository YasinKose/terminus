import type { PaneNode, TerminalLeaf } from "@/features/panes/model";
import { collectTerminalIds, findNode } from "@/features/panes/tree";
import type { WorkspaceView } from "@/lib/tauri/contracts";
import type { AttentionReason } from "./programStatus";

function parseRoot(rootJson: string | null): PaneNode | null {
  if (!rootJson) return null;
  try {
    return JSON.parse(rootJson) as PaneNode;
  } catch {
    return null;
  }
}

export function findTerminal(
  workspaces: WorkspaceView[],
  sessionId: string,
): { workspace: WorkspaceView; leaf: TerminalLeaf } | null {
  for (const workspace of workspaces) {
    const leaf = findNode(parseRoot(workspace.rootJson), sessionId);
    if (leaf?.type === "terminal") return { workspace, leaf };
  }
  return null;
}

/** How many terminals of a workspace wait for the user. */
export function countWaiting(
  rootJson: string | null,
  waiting: Record<string, AttentionReason>,
): number {
  if (Object.keys(waiting).length === 0) return 0;
  return collectTerminalIds(parseRoot(rootJson)).filter((id) => id in waiting)
    .length;
}
