import { useProjectStore } from "@/features/projects/projectStore";
import { useSettingsStore } from "@/features/settings/settingsStore";
import { useSourcePreviewStore } from "@/features/source-preview/sourcePreviewStore";
import { getDefaultTerminalRuntimeRegistryIfInitialized } from "@/features/terminal/runtime";
import { useUiStore } from "@/features/ui/uiStore";
import { parseRoot } from "@/features/panes/parseRoot";
import { setPaneHidden } from "@/features/panes/tree";
import { changeLayout, isClosing, toRecord } from "@/features/workspaces/layout";
import { lastSelection, noteSelection } from "@/features/workspaces/selection";
import { useWorkspaceStore } from "@/features/workspaces/workspaceStore";
import { findTerminal, type FoundTerminal } from "./findTerminal";

/** It can be moved again between two looks, but not forever. */
const MAX_TRIES = 3;

/**
 * Shows and selects a terminal wherever it is. Gives up when it was closed, or
 * when the user has gone somewhere else meanwhile.
 */
export async function openTerminal(sessionId: string): Promise<void> {
  const locate = () => {
    const found = findTerminal(
      useWorkspaceStore.getState().workspaces,
      sessionId,
    );
    return found && !isClosing(found.workspace.id) ? found : null;
  };
  let selection = noteSelection();
  const superseded = () => lastSelection() !== selection;

  for (let tries = 0; tries < MAX_TRIES; tries += 1) {
    // After the changes that are being saved, as one may be moving it.
    const found = await changeLayout(async () => {
      const current = superseded() ? null : locate();
      // Before its workspace is: that gives the keyboard to its selected pane.
      if (current) await select(current);
      return current;
    });
    if (!found || superseded()) return;

    useSettingsStore.getState().setSettingsOpen(false);
    useSourcePreviewStore.getState().close();
    const { id, projectId } = found.workspace;
    const opened = useProjectStore.getState().selectWorkspace(projectId, id);
    selection = lastSelection();
    await opened;
    if (superseded()) return;
    if (locate()?.workspace.id === id) {
      getDefaultTerminalRuntimeRegistryIfInitialized()?.get(sessionId)?.focus();
      return;
    }
  }
}

async function select({ leaf, workspace }: FoundTerminal): Promise<void> {
  const ui = useUiStore.getState();
  const maximised = ui.focusedPanes[workspace.id];
  if (maximised && maximised !== leaf.id) {
    ui.setFocusedPane(workspace.id, null);
  }
  if (!leaf.hidden && workspace.activePaneId === leaf.id) return;
  const root = parseRoot(workspace.rootJson);
  const next = root && setPaneHidden(root, leaf.id, false);
  if (!next?.ok) return;
  await useWorkspaceStore
    .getState()
    .saveWorkspace(toRecord(workspace, next.value, leaf.id));
}
