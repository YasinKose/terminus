import { useProjectStore } from "@/features/projects/projectStore";
import { useSettingsStore } from "@/features/settings/settingsStore";
import { useSourcePreviewStore } from "@/features/source-preview/sourcePreviewStore";
import { getDefaultTerminalRuntimeRegistryIfInitialized } from "@/features/terminal/runtime";
import { useUiStore } from "@/features/ui/uiStore";
import { parseRoot } from "@/features/panes/parseRoot";
import { setPaneHidden } from "@/features/panes/tree";
import { changeLayout, toRecord } from "@/features/workspaces/layout";
import { useWorkspaceStore } from "@/features/workspaces/workspaceStore";
import { findTerminal } from "./findTerminal";

/** It can be moved again between two looks, but not forever. */
const MAX_TRIES = 3;

/** Shows and selects a terminal wherever it is; a closed one is ignored. */
export async function openTerminal(sessionId: string): Promise<void> {
  const locate = () =>
    findTerminal(useWorkspaceStore.getState().workspaces, sessionId);

  for (let tries = 0; tries < MAX_TRIES; tries += 1) {
    // After the changes that are being saved, as one may be moving it.
    const found = await changeLayout(async () => locate());
    if (!found) return;
    const { id, projectId } = found.workspace;

    useSettingsStore.getState().setSettingsOpen(false);
    useSourcePreviewStore.getState().close();
    await useProjectStore.getState().selectWorkspace(projectId, id);
    if (await changeLayout(() => showIn(id, sessionId))) {
      getDefaultTerminalRuntimeRegistryIfInitialized()?.get(sessionId)?.focus();
      return;
    }
  }
}

/** False when the terminal is no longer in that workspace. */
async function showIn(
  workspaceId: string,
  sessionId: string,
): Promise<boolean> {
  const store = useWorkspaceStore.getState();
  const current = findTerminal(store.workspaces, sessionId);
  if (current?.workspace.id !== workspaceId) return false;
  const ui = useUiStore.getState();
  const maximised = ui.focusedPanes[workspaceId];
  if (maximised && maximised !== sessionId) {
    ui.setFocusedPane(workspaceId, null);
  }
  const { leaf, workspace } = current;
  if (!leaf.hidden && workspace.activePaneId === sessionId) return true;
  const root = parseRoot(workspace.rootJson);
  const next = root && setPaneHidden(root, sessionId, false);
  if (!next?.ok) return false;
  await store.saveWorkspace(toRecord(workspace, next.value, sessionId));
  return true;
}
