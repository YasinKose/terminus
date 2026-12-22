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

/** Shows and selects a terminal wherever it is; a closed one is ignored. */
export async function openTerminal(sessionId: string): Promise<void> {
  const found = findTerminal(
    useWorkspaceStore.getState().workspaces,
    sessionId,
  );
  if (!found) return;
  const { workspace } = found;

  useSettingsStore.getState().setSettingsOpen(false);
  useSourcePreviewStore.getState().close();
  await useProjectStore
    .getState()
    .selectWorkspace(workspace.projectId, workspace.id);

  const shown = await changeLayout(async () => {
    const store = useWorkspaceStore.getState();
    // It may have been closed or moved while the selection was saved.
    const current = findTerminal(store.workspaces, sessionId);
    if (current?.workspace.id !== workspace.id) return false;
    const ui = useUiStore.getState();
    const maximised = ui.focusedPanes[workspace.id];
    if (maximised && maximised !== sessionId) {
      ui.setFocusedPane(workspace.id, null);
    }
    const { leaf } = current;
    if (!leaf.hidden && current.workspace.activePaneId === sessionId) {
      return true;
    }
    const root = parseRoot(current.workspace.rootJson);
    const next = root && setPaneHidden(root, sessionId, false);
    if (!next?.ok) return false;
    await store.saveWorkspace(
      toRecord(current.workspace, next.value, sessionId),
    );
    return true;
  });
  if (!shown) return;
  getDefaultTerminalRuntimeRegistryIfInitialized()?.get(sessionId)?.focus();
}
