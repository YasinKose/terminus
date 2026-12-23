import type { PaneNode, TreeResult } from "@/features/panes/model";
import { parseRoot } from "@/features/panes/parseRoot";
import { collectTerminalIds, collectVisibleIds } from "@/features/panes/tree";
import { useUiStore } from "@/features/ui/uiStore";
import type { WorkspaceRecord, WorkspaceView } from "@/lib/tauri/contracts";
import {
  endWish,
  noteSelection,
  wishedInstead,
  wishedPane,
  wishPane,
} from "./selection";
import { useWorkspaceStore } from "./workspaceStore";

export type LayoutChange = (root: PaneNode) => TreeResult<PaneNode>;

let queue: Promise<unknown> = Promise.resolve();

/**
 * Runs layout changes one after the other. A change is saved before the store
 * shows it, so two at once would start from the same layout and one would be
 * lost, together with the terminals it added. Do not nest, and wait for no
 * program in here: until it ends, all that the user does would wait as well.
 */
export function changeLayout<T>(change: () => Promise<T>): Promise<T> {
  const run = queue.then(change, change);
  queue = run.catch(() => undefined);
  return run;
}

export function toRecord(
  workspace: WorkspaceView,
  root: PaneNode | null,
  activePaneId: string | null = workspace.activePaneId,
): WorkspaceRecord {
  return {
    id: workspace.id,
    projectId: workspace.projectId,
    name: workspace.name,
    rootJson: root ? JSON.stringify(root) : null,
    activePaneId,
    position: workspace.position,
    createdAt: workspace.createdAt,
    updatedAt: Date.now(),
  };
}

/** A workspace takes no more changes while its programs are being ended. */
export function isClosing(workspaceId: string): boolean {
  const { closingWorkspaces, quitting } = useUiStore.getState();
  return quitting || closingWorkspaces.includes(workspaceId);
}

/** A workspace whose layout can be changed. */
export function openWorkspace(workspaceId: string): WorkspaceView | null {
  return isClosing(workspaceId)
    ? null
    : useWorkspaceStore.getState().getWorkspace(workspaceId);
}

/** Every terminal of some workspaces, hidden ones included. */
export function terminalsIn(
  workspaces: Pick<WorkspaceView, "rootJson">[],
): string[] {
  return workspaces.flatMap(({ rootJson }) =>
    collectTerminalIds(parseRoot(rootJson)),
  );
}

/** The selected terminal, or the first one on screen. */
export function activePaneOf(
  workspace: Pick<WorkspaceView, "rootJson" | "activePaneId"> | null,
): string | null {
  const visible = collectVisibleIds(parseRoot(workspace?.rootJson));
  const active = workspace?.activePaneId;
  return active && visible.includes(active) ? active : (visible[0] ?? null);
}

/** Where the user works: the pane they went to last, saved or not yet. */
export function currentPane(workspaceId: string): string | null {
  const workspace = openWorkspace(workspaceId);
  return (workspace && wishedInstead(workspace)) ?? activePaneOf(workspace);
}

/** Changes the layout of one workspace; nothing happens when it is gone. */
export function updateLayout(
  workspaceId: string,
  change: LayoutChange,
  activePaneId?: string,
): Promise<void> {
  return changeLayout(async () => {
    const workspace = openWorkspace(workspaceId);
    const root = parseRoot(workspace?.rootJson);
    if (!workspace || !root) return;
    const next = change(root);
    if (!next.ok) throw new Error(next.error);
    await useWorkspaceStore
      .getState()
      .saveWorkspace(toRecord(workspace, next.value, activePaneId));
  });
}

export function activatePane(
  workspaceId: string,
  paneId: string,
): Promise<void> {
  noteSelection();
  // One that was picked before does not stay in front of it.
  useUiStore.getState().setPreviewed(null);
  const wish = wishPane(workspaceId, paneId);
  return changeLayout(async () => {
    if (wishedPane(workspaceId) !== wish) return;
    try {
      const workspace = openWorkspace(workspaceId);
      const root = parseRoot(workspace?.rootJson);
      if (!workspace || !collectVisibleIds(root).includes(paneId)) return;
      if (workspace.activePaneId === paneId && !wish.unsaved) return;
      await useWorkspaceStore
        .getState()
        .saveWorkspace(toRecord(workspace, root, paneId));
    } finally {
      endWish(workspaceId, wish);
    }
  });
}
