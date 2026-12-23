import type { TerminalLeaf } from "@/features/panes/model";
import { parseRoot } from "@/features/panes/parseRoot";
import { collectTerminalIds, findNode } from "@/features/panes/tree";
import type { WorkspaceView } from "@/lib/tauri/contracts";
import type { AttentionReason } from "./programStatus";

export type FoundTerminal = { workspace: WorkspaceView; leaf: TerminalLeaf };

export function findTerminal(
  workspaces: WorkspaceView[],
  sessionId: string,
): FoundTerminal | null {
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
