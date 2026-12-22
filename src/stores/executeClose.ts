import { parseRoot } from "@/features/panes/parseRoot";
import { collectTerminalIds, removePane } from "@/features/panes/tree";
import { getDefaultTerminalRuntimeRegistry } from "@/features/terminal/runtime";
import { forgetTerminal } from "@/features/notifications/attention";
import { findTerminal } from "@/features/notifications/findTerminal";
import { useSessionMemory } from "@/features/sessions/sessionMemory";
import { useTerminalStore } from "@/features/terminal/terminalStore";
import { useProjectStore } from "@/features/projects/projectStore";
import { useUiStore } from "@/features/ui/uiStore";
import {
  activePaneOf,
  changeLayout,
  toRecord,
} from "@/features/workspaces/layout";
import { useWorkspaceStore } from "@/features/workspaces/workspaceStore";
import { errorCode, errorMessage } from "@/lib/errors";
import { tauriPtyApi, type PtyApi } from "@/lib/tauri/pty";
import type { CloseRequest } from "./closeRequestStore";
import { useCloseRequestStore } from "./closeRequestStore";

export type WindowExitApi = {
  destroy: () => Promise<void>;
};

export type ExecuteCloseDeps = {
  ptyApi?: PtyApi;
  registry?: { delete: (sessionId: string) => void; disposeAll?: () => void };
  destroyWindow?: () => Promise<void>;
};

async function closeSession(
  sessionId: string,
  ptyApi: PtyApi,
  registry: { delete: (id: string) => void },
): Promise<void> {
  useTerminalStore.getState().markClosing(sessionId);
  try {
    await ptyApi.closePty(sessionId);
  } catch (error) {
    if (errorCode(error) !== "SESSION_NOT_FOUND") {
      useTerminalStore.getState().markError(sessionId, {
        code: errorCode(error) ?? "PTY_CLOSE_FAILED",
        message: errorMessage(error),
        recoverable: true,
      });
      throw error;
    }
  }
  registry.delete(sessionId);
  useTerminalStore.getState().removeSession(sessionId);
  forgetTerminal(sessionId);
}

/**
 * Ends every terminal of some workspaces, then removes them. Layout changes
 * wait and panes are off meanwhile: a terminal opened or shown in between
 * would go on without a place in any list.
 */
function closeWorkspaces(
  listIds: () => string[],
  remove: () => Promise<void>,
  ptyApi: PtyApi,
  registry: { delete: (id: string) => void },
): Promise<void> {
  return changeLayout(async () => {
    const ids = listIds();
    const ui = useUiStore.getState();
    ui.setClosingWorkspaces(ids);
    try {
      for (const id of ids) {
        const workspace = useWorkspaceStore.getState().getWorkspace(id);
        for (const terminal of collectTerminalIds(
          parseRoot(workspace?.rootJson),
        )) {
          await closeSession(terminal, ptyApi, registry);
          useSessionMemory.getState().forget(terminal);
        }
      }
      await remove();
      ui.clearFocusedPanes(ids);
    } finally {
      ui.setClosingWorkspaces([]);
    }
  });
}

export async function executeClose(
  request: CloseRequest,
  deps: ExecuteCloseDeps = {},
): Promise<void> {
  const ptyApi = deps.ptyApi ?? tauriPtyApi;
  const registry = deps.registry ?? getDefaultTerminalRuntimeRegistry();

  switch (request.kind) {
    case "terminal": {
      const { sessionId } = request;
      const store = () => useWorkspaceStore.getState();
      if (!findTerminal(store().workspaces, sessionId)) {
        throw new Error(`terminal not found: ${sessionId}`);
      }
      // Nothing may show or move it while its shell ends.
      await changeLayout(async () => {
        await closeSession(sessionId, ptyApi, registry);
        useSessionMemory.getState().forget(sessionId);
        const workspace = findTerminal(store().workspaces, sessionId)?.workspace;
        const root = parseRoot(workspace?.rootJson);
        if (!workspace || !root) return;
        useUiStore.getState().stopKeepingEmpty(workspace.id);
        if (useUiStore.getState().focusedPanes[workspace.id] === sessionId) {
          useUiStore.getState().setFocusedPane(workspace.id, null);
        }
        const removed = removePane(root, sessionId);
        if (!removed.ok) throw new Error(removed.error);
        await store().saveWorkspace(
          toRecord(
            workspace,
            removed.value,
            activePaneOf({
              rootJson: removed.value ? JSON.stringify(removed.value) : null,
              activePaneId: workspace.activePaneId,
            }),
          ),
        );
      });
      break;
    }
    case "workspace": {
      const { workspaceId } = request;
      if (!useWorkspaceStore.getState().getWorkspace(workspaceId)) {
        throw new Error(`workspace not found: ${workspaceId}`);
      }
      await closeWorkspaces(
        () => [workspaceId],
        () => useWorkspaceStore.getState().removeWorkspace(workspaceId),
        ptyApi,
        registry,
      );
      break;
    }
    case "project": {
      const { projectId } = request;
      await closeWorkspaces(
        () =>
          useWorkspaceStore
            .getState()
            .listForProject(projectId)
            .map(({ id }) => id),
        () => useProjectStore.getState().removeProject(projectId),
        ptyApi,
        registry,
      );
      break;
    }
    case "application": {
      const sessions = Object.keys(useTerminalStore.getState().sessions);
      // Ending the programs must not look like the user ended them.
      await useSessionMemory.getState().freeze();
      try {
        for (const id of sessions) {
          await closeSession(id, ptyApi, registry);
        }
      } catch (error) {
        useSessionMemory.getState().thaw();
        throw error;
      }
      registry.disposeAll?.();
      useCloseRequestStore.getState().setAllowExit(true);
      if (deps.destroyWindow) {
        await deps.destroyWindow();
      }
      break;
    }
  }

  useCloseRequestStore.getState().clear();
}
