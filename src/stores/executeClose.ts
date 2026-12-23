import { parseRoot } from "@/features/panes/parseRoot";
import { removePane } from "@/features/panes/tree";
import { freezeSessions, forgetResume } from "@/features/claude/resume";
import { getDefaultTerminalRuntimeRegistryIfInitialized } from "@/features/terminal/runtime";
import { forgetTerminal } from "@/features/notifications/attention";
import { findTerminal } from "@/features/notifications/findTerminal";
import { useSessionMemory } from "@/features/sessions/sessionMemory";
import {
  runningTerminals,
  useTerminalStore,
} from "@/features/terminal/terminalStore";
import { useProjectStore } from "@/features/projects/projectStore";
import { useUiStore } from "@/features/ui/uiStore";
import {
  activePaneOf,
  changeLayout,
  terminalsIn,
  toRecord,
} from "@/features/workspaces/layout";
import { useWorkspaceStore } from "@/features/workspaces/workspaceStore";
import { errorCode, errorMessage } from "@/lib/errors";
import type { WorkspaceView } from "@/lib/tauri/contracts";
import { tauriPtyApi, type PtyApi } from "@/lib/tauri/pty";
import type { CloseRequest } from "./closeRequestStore";
import { useCloseRequestStore } from "./closeRequestStore";

export type WindowExitApi = {
  destroy: () => Promise<void>;
};

type Registry = {
  delete: (sessionId: string) => void;
  disposeAll?: () => void;
};

export type ExecuteCloseDeps = {
  ptyApi?: PtyApi;
  registry?: Registry;
  destroyWindow?: () => Promise<void>;
};

/** Ends the program of a terminal; what it showed stays until `letGo`. */
async function endProgram(sessionId: string, ptyApi: PtyApi): Promise<void> {
  useTerminalStore.getState().markClosing(sessionId);
  try {
    await ptyApi.closePty(sessionId);
  } catch (error) {
    if (errorCode(error) === "SESSION_NOT_FOUND") return;
    useTerminalStore.getState().markError(sessionId, {
      code: errorCode(error) ?? "PTY_CLOSE_FAILED",
      message: errorMessage(error),
      recoverable: true,
    });
    throw error;
  }
}

/** Asked for when needed: the first terminal can come on screen meanwhile. */
type FindRegistry = () => Registry | null;

function letGo(sessionId: string, registry: FindRegistry): void {
  registry()?.delete(sessionId);
  useTerminalStore.getState().removeSession(sessionId);
  forgetTerminal(sessionId);
  forgetResume(sessionId);
}

/**
 * Ends every terminal of some workspaces, then removes them. Layout changes
 * wait and panes are off meanwhile: a terminal opened or shown in between
 * would go on without a place in any list. Does nothing and returns false when
 * a terminal is there that the user did not agree to end.
 */
function closeWorkspaces(
  listIds: () => string[],
  agreed: string[],
  remove: () => Promise<void>,
  ptyApi: PtyApi,
  registry: FindRegistry,
): Promise<boolean> {
  return changeLayout(async () => {
    const ids = listIds();
    const terminals = terminalsIn(
      useWorkspaceStore
        .getState()
        .workspaces.filter(({ id }) => ids.includes(id)),
    );
    if (terminals.some((id) => !agreed.includes(id))) return false;
    const ui = useUiStore.getState();
    ui.setClosingWorkspaces(ids);
    try {
      for (const terminal of terminals) {
        await endProgram(terminal, ptyApi);
        letGo(terminal, registry);
        useSessionMemory.getState().forget(terminal);
      }
      await remove();
      ui.clearFocusedPanes(ids);
    } finally {
      ui.setClosingWorkspaces([]);
    }
    return true;
  });
}

function workspacesOf(projectId: string): WorkspaceView[] {
  return useWorkspaceStore.getState().listForProject(projectId);
}

/** Its place is still there, and the pane offers a new shell. */
function keepEnded(sessionId: string): void {
  useTerminalStore.getState().markExited(sessionId, null);
  forgetTerminal(sessionId);
}

/** Removes a terminal from its workspace, and gives it back if that fails. */
async function closeTerminal(
  { sessionId, projectId }: Extract<CloseRequest, { kind: "terminal" }>,
  ptyApi: PtyApi,
  registry: FindRegistry,
): Promise<void> {
  // Known as closing, no shell starts in it should it come on screen now.
  useTerminalStore.getState().ensureSession(sessionId, projectId);
  await endProgram(sessionId, ptyApi);
  try {
    const store = useWorkspaceStore.getState();
    const workspace = findTerminal(store.workspaces, sessionId)?.workspace;
    const root = parseRoot(workspace?.rootJson);
    if (workspace && root) {
      const ui = useUiStore.getState();
      ui.stopKeepingEmpty(workspace.id);
      if (ui.focusedPanes[workspace.id] === sessionId) {
        ui.setFocusedPane(workspace.id, null);
      }
      const removed = removePane(root, sessionId);
      if (!removed.ok) throw new Error(removed.error);
      await store.saveWorkspace(
        toRecord(
          workspace,
          removed.value,
          activePaneOf({
            rootJson: removed.value ? JSON.stringify(removed.value) : null,
            activePaneId: workspace.activePaneId,
          }),
        ),
      );
    }
  } catch (error) {
    keepEnded(sessionId);
    throw error;
  }
  letGo(sessionId, registry);
  useSessionMemory.getState().forget(sessionId);
}

/** Returns false when a shell runs that the user did not agree to end. */
async function closeApplication(
  agreed: string[],
  ptyApi: PtyApi,
  registry: FindRegistry,
  destroyWindow: () => Promise<void>,
): Promise<boolean> {
  const sessions = () => useTerminalStore.getState().sessions;
  const stay = () => {
    useCloseRequestStore.getState().setAllowExit(false);
    useSessionMemory.getState().thaw();
    useUiStore.getState().setQuitting(false);
  };
  const ended: string[] = [];
  // No shell starts any more, not even while the last answers come in.
  useUiStore.getState().setQuitting(true);
  try {
    // Ending the programs must not look like the user ended them.
    await freezeSessions();
    if (runningTerminals(sessions()).some((id) => !agreed.includes(id))) {
      stay();
      return false;
    }
    for (const id of Object.keys(sessions())) {
      await endProgram(id, ptyApi);
      ended.push(id);
    }
    useCloseRequestStore.getState().setAllowExit(true);
    await destroyWindow();
  } catch (error) {
    ended.forEach(keepEnded);
    stay();
    throw error;
  }
  for (const id of ended) letGo(id, registry);
  registry()?.disposeAll?.();
  return true;
}

export async function executeClose(
  request: CloseRequest,
  deps: ExecuteCloseDeps = {},
): Promise<void> {
  const ptyApi = deps.ptyApi ?? tauriPtyApi;
  const registry = () =>
    deps.registry ?? getDefaultTerminalRuntimeRegistryIfInitialized();

  switch (request.kind) {
    case "terminal": {
      const { sessionId } = request;
      if (!findTerminal(useWorkspaceStore.getState().workspaces, sessionId)) {
        throw new Error(`terminal not found: ${sessionId}`);
      }
      // Nothing may show or move it while its shell ends.
      await changeLayout(() => closeTerminal(request, ptyApi, registry));
      break;
    }
    case "workspace": {
      const { workspaceId } = request;
      const store = () => useWorkspaceStore.getState();
      if (!store().getWorkspace(workspaceId)) {
        throw new Error(`workspace not found: ${workspaceId}`);
      }
      const closed = await closeWorkspaces(
        () => [workspaceId],
        request.terminalIds,
        () => store().removeWorkspace(workspaceId),
        ptyApi,
        registry,
      );
      const workspace = store().getWorkspace(workspaceId);
      if (!closed && workspace) {
        useCloseRequestStore.getState().requestClose({
          ...request,
          terminalIds: terminalsIn([workspace]),
          changed: true,
        });
        return;
      }
      break;
    }
    case "project": {
      const { projectId } = request;
      const closed = await closeWorkspaces(
        () => workspacesOf(projectId).map(({ id }) => id),
        request.terminalIds,
        () => useProjectStore.getState().removeProject(projectId),
        ptyApi,
        registry,
      );
      if (!closed) {
        const workspaces = workspacesOf(projectId);
        useCloseRequestStore.getState().requestClose({
          ...request,
          terminalIds: terminalsIn(workspaces),
          workspaceCount: workspaces.length,
        });
        return;
      }
      break;
    }
    case "application": {
      const quit = await closeApplication(
        request.terminalIds,
        ptyApi,
        registry,
        async () => deps.destroyWindow?.(),
      );
      if (!quit) {
        useCloseRequestStore.getState().requestClose({
          ...request,
          terminalIds: runningTerminals(useTerminalStore.getState().sessions),
        });
        return;
      }
      break;
    }
  }

  // The user can have been asked about something else meanwhile.
  const { request: asked, clear } = useCloseRequestStore.getState();
  if (asked === request) clear();
}
