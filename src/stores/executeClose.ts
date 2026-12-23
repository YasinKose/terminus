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
import i18n from "@/i18n";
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
 * Ends every terminal of some workspaces, then removes them. Panes are off
 * meanwhile and nothing can be moved in or out, while other workspaces go on.
 * Returns false when a terminal is there that the user did not agree to end.
 */
async function closeWorkspaces(
  listIds: () => string[],
  agreed: string[],
  remove: () => Promise<void>,
  ptyApi: PtyApi,
  registry: FindRegistry,
): Promise<boolean> {
  const ui = useUiStore.getState();
  const listTerminals = (ids: string[]) =>
    terminalsIn(
      useWorkspaceStore
        .getState()
        .workspaces.filter(({ id }) => ids.includes(id)),
    );
  // After the changes that are being saved, as one may be adding a terminal.
  const ids = await changeLayout(async () => {
    const found = listIds();
    if (listTerminals(found).some((id) => !agreed.includes(id))) return null;
    ui.startClosing(found);
    return found;
  });
  if (!ids) return false;

  const ended: string[] = [];
  try {
    for (const id of listTerminals(ids)) {
      await endProgram(id, ptyApi);
      ended.push(id);
    }
    const removed = await changeLayout(async () => {
      // A project can have got another workspace since.
      const left = listTerminals(listIds());
      if (left.some((id) => !ended.includes(id))) return false;
      await remove();
      return true;
    });
    if (!removed) {
      ended.forEach(keepEnded);
      return false;
    }
  } catch (error) {
    ended.forEach(keepEnded);
    throw error;
  } finally {
    ui.stopClosing(ids);
  }
  ui.clearFocusedPanes(ids);
  for (const id of ended) {
    letGo(id, registry);
    useSessionMemory.getState().forget(id);
  }
  return true;
}

/** Asks about the same thing again, unless the user is being asked another. */
function askAgain(request: CloseRequest, changed: CloseRequest): void {
  const { request: open, requestClose } = useCloseRequestStore.getState();
  // A click that is meant for that one must not end something else.
  if (open && open !== request) throw new Error(i18n.t("errors.closeChanged"));
  requestClose(changed);
}

/** Closes that go on; quitting waits until they are saved. */
const underWay = new Set<Promise<void>>();

function workspacesOf(projectId: string): WorkspaceView[] {
  return useWorkspaceStore.getState().listForProject(projectId);
}

/** Its place is still there, and the pane offers a new shell. */
function keepEnded(sessionId: string): void {
  useTerminalStore.getState().markExited(sessionId, null);
  forgetTerminal(sessionId);
}

/** Removes a terminal from the workspace it is in by now. */
async function takeOut(sessionId: string): Promise<void> {
  const store = useWorkspaceStore.getState();
  const workspace = findTerminal(store.workspaces, sessionId)?.workspace;
  const root = parseRoot(workspace?.rootJson);
  if (!workspace || !root) return;
  const ui = useUiStore.getState();
  ui.stopKeepingEmpty(workspace.id);
  if (ui.focusedPanes[workspace.id] === sessionId) {
    ui.setFocusedPane(workspace.id, null);
  }
  const removed = removePane(root, sessionId);
  if (!removed.ok) throw new Error(removed.error);
  const rootJson = removed.value ? JSON.stringify(removed.value) : null;
  const active = activePaneOf({
    rootJson,
    activePaneId: workspace.activePaneId,
  });
  await store.saveWorkspace(toRecord(workspace, removed.value, active));
}

/** Ends a terminal and removes it, and gives it back if that fails. */
async function closeTerminal(
  { sessionId, projectId }: Extract<CloseRequest, { kind: "terminal" }>,
  ptyApi: PtyApi,
  registry: FindRegistry,
): Promise<void> {
  // Known as closing, no shell starts in it should it come on screen meanwhile.
  useTerminalStore.getState().ensureSession(sessionId, projectId);
  await endProgram(sessionId, ptyApi);
  try {
    await changeLayout(() => takeOut(sessionId));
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
    await Promise.allSettled(underWay);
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

export function executeClose(
  request: CloseRequest,
  deps: ExecuteCloseDeps = {},
): Promise<void> {
  const closing = close(request, deps);
  if (request.kind !== "application") {
    const done = () => underWay.delete(closing);
    underWay.add(closing);
    closing.then(done, done);
  }
  return closing;
}

async function close(
  request: CloseRequest,
  deps: ExecuteCloseDeps,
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
      await closeTerminal(request, ptyApi, registry);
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
        // It can be gone together with its project by then.
        async () => {
          if (store().getWorkspace(workspaceId)) {
            await store().removeWorkspace(workspaceId);
          }
        },
        ptyApi,
        registry,
      );
      const workspace = store().getWorkspace(workspaceId);
      if (!closed && workspace) {
        askAgain(request, {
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
        askAgain(request, {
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
        askAgain(request, {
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
