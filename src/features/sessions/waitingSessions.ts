import type { AttentionReason } from "@/features/notifications/programStatus";
import type { TerminalLeaf } from "@/features/panes/model";
import { parseRoot } from "@/features/panes/parseRoot";
import { collectTerminals } from "@/features/panes/tree";
import type { WorkspaceView } from "@/lib/tauri/contracts";

/** Most urgent first. */
const ORDER: AttentionReason[] = ["blocked", "failed", "notice", "finished"];

export type WaitingSession = {
  leaf: TerminalLeaf;
  workspace: WorkspaceView;
  reason: AttentionReason;
};

/** Every terminal that waits for the user, in all projects. */
export function listWaiting(
  workspaces: WorkspaceView[],
  waiting: Record<string, AttentionReason>,
): WaitingSession[] {
  if (Object.keys(waiting).length === 0) return [];
  return workspaces
    .flatMap((workspace) =>
      collectTerminals(parseRoot(workspace.rootJson)).flatMap((leaf) => {
        const reason = waiting[leaf.id];
        return reason ? [{ leaf, workspace, reason }] : [];
      }),
    )
    .sort((a, b) => ORDER.indexOf(a.reason) - ORDER.indexOf(b.reason));
}
