import { useProjectStore } from "@/features/projects/projectStore";
import { useSettingsStore } from "@/features/settings/settingsStore";
import { useSourcePreviewStore } from "@/features/source-preview/sourcePreviewStore";
import { getDefaultTerminalRuntimeRegistryIfInitialized } from "@/features/terminal/runtime";
import { useUiStore } from "@/features/ui/uiStore";
import { useWorkspaceStore } from "@/features/workspaces/workspaceStore";
import { findTerminal } from "./findTerminal";

/** Shows a terminal wherever it is; one that was closed is ignored. */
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

  // It may have been closed or moved while the selection was saved.
  const current = findTerminal(
    useWorkspaceStore.getState().workspaces,
    sessionId,
  )?.workspace;
  if (current?.id !== workspace.id) return;

  const ui = useUiStore.getState();
  const maximised = ui.focusedPanes[workspace.id];
  if (maximised && maximised !== sessionId) {
    ui.setFocusedPane(workspace.id, null);
  }
  if (current.activePaneId !== sessionId) {
    await useWorkspaceStore
      .getState()
      .saveWorkspace({ ...current, activePaneId: sessionId });
  }
  getDefaultTerminalRuntimeRegistryIfInitialized()?.get(sessionId)?.focus();
}
