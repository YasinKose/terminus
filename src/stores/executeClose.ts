import { flushSync } from "react-dom";
import { parseRoot } from "@/features/panes/parseRoot";
import { collectTerminals, removePane } from "@/features/panes/tree";
import {
  forgetResume,
  freezeSessions,
  lookOnceMore,
} from "@/features/claude/resume";
import {
  useEditorStore,
  type ClosingFiles,
} from "@/features/editor/editorStore";
import { findLiveSession } from "@/features/terminal/liveSession";
import { getDefaultTerminalRuntimeRegistryIfInitialized } from "@/features/terminal/runtime";
import { forgetTerminal } from "@/features/notifications/attention";
import { findTerminal } from "@/features/notifications/findTerminal";
import { useSessionMemory } from "@/features/sessions/sessionMemory";
import { beQuiet, quietly } from "@/features/terminal/mayTakeKeyboard";
import { resolveSplitCwd } from "@/features/terminal/splitCwd";
import {
  canStop,
  isStopped,
  whileStopping,
} from "@/features/terminal/stopped";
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
import { textAtRisk, useCloseRequestStore } from "./closeRequestStore";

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
 * Returns false when a terminal is there that the user did not agree to end, or
 * text that they have not given up.
 */
async function closeWorkspaces(
  listIds: () => string[],
  agreed: string[],
  losesText: () => boolean,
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
    if (losesText()) return null;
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
      // The user could go on writing until now.
      if (losesText()) return false;
      await quietly(remove);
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
    const endQuiet = beQuiet();
    ui.stopClosing(ids);
    endQuiet();
  }
  ui.clearFocusedPanes(ids);
  for (const id of ended) {
    letGo(id, registry);
    useSessionMemory.getState().forget(id);
  }
  return true;
}

/**
 * While `close` runs, nothing is done in the files that go with it. They work
 * again when it gives false or fails, before anything is asked or said.
 */
async function withFilesOff(
  files: ClosingFiles,
  close: () => Promise<boolean>,
): Promise<boolean> {
  const setClosing = (change: (closing: ClosingFiles[]) => ClosingFiles[]) =>
    useEditorStore.setState(({ closing }) => ({ closing: change(closing) }));
  setClosing((closing) => [...closing, files]);
  let isGone = false;
  try {
    isGone = await close();
    return isGone;
  } finally {
    // Once Terminus ends, nothing works again. Otherwise drawn at once, so that
    // the keyboard is back before a question takes it.
    if (!isGone || files.projectId !== null) {
      flushSync(() =>
        setClosing((closing) => closing.filter((other) => other !== files)),
      );
    }
  }
}

/** Asks about the same thing again, unless the user is being asked another. */
function askAgain(request: CloseRequest, changed: CloseRequest): void {
  const { request: open, requestClose } = useCloseRequestStore.getState();
  const isTabAsked = useEditorStore.getState().closingTab !== null;
  // A click that is meant for that one must not end something else.
  if (isTabAsked || (open && open !== request)) {
    throw new Error(i18n.t("errors.closeChanged"));
  }
  requestClose(changed);
}

/** Closes that go on; quitting waits until they are saved. */
const underWay = new Set<Promise<void>>();

function noteUnderWay(action: Promise<void>): Promise<void> {
  const done = () => underWay.delete(action);
  underWay.add(action);
  action.then(done, done);
  return action;
}

/** Until then, ending every terminal would leave some of it undone. */
export async function closesSettled(): Promise<void> {
  await Promise.allSettled(underWay);
}

/** What goes on with a terminal; the next thing waits for it. */
const turns = new Map<string, Promise<void>>();

function inTurn(sessionId: string, action: () => Promise<void>): Promise<void> {
  const before = turns.get(sessionId);
  const turn = before ? before.then(action, action) : action();
  const done = () => {
    if (turns.get(sessionId) === turn) turns.delete(sessionId);
  };
  turns.set(sessionId, turn);
  turn.then(done, done);
  return turn;
}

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
  const record = toRecord(workspace, removed.value, active);
  await quietly(() => store.saveWorkspace(record));
}

/** Ends a terminal and removes it, and gives it back if that fails. */
async function closeTerminal(
  { sessionId, projectId }: Extract<CloseRequest, { kind: "terminal" }>,
  ptyApi: PtyApi,
  registry: FindRegistry,
): Promise<void> {
  const wasStopped = isStopped(sessionId);
  // Known as closing, no shell starts in it should it come on screen meanwhile.
  useTerminalStore.getState().ensureSession(sessionId, projectId);
  await endProgram(sessionId, ptyApi);
  try {
    await changeLayout(() => takeOut(sessionId));
  } catch (error) {
    if (wasStopped) useTerminalStore.getState().removeSession(sessionId);
    else keepEnded(sessionId);
    throw error;
  }
  letGo(sessionId, registry);
  useSessionMemory.getState().forget(sessionId);
}

/**
 * Ends a terminal as quitting does, but keeps its place and what is known about
 * it. Nothing ends before that is saved. With `within`, only while it is in that
 * workspace.
 */
async function stop(
  sessionId: string,
  ptyApi: PtyApi,
  registry: FindRegistry,
  within?: string,
): Promise<void> {
  const memory = () => useSessionMemory.getState();
  // A shell that is only starting could not be found, and would run on.
  const settled = () =>
    findLiveSession(
      getDefaultTerminalRuntimeRegistryIfInitialized()?.get(sessionId),
    )?.settled();
  await settled();
  const [cwd] = await Promise.all([
    resolveSplitCwd(sessionId, ptyApi),
    lookOnceMore(sessionId),
  ]);
  // It can have come on screen for the first time meanwhile.
  await settled();
  const found = findTerminal(useWorkspaceStore.getState().workspaces, sessionId);
  if (!found || !canStop(found.leaf)) return;
  if (within && found.workspace.id !== within) return;
  if (useUiStore.getState().closingWorkspaces.includes(found.workspace.id)) {
    return;
  }

  const before = memory().entries[sessionId];
  memory().remember(sessionId, {
    stopped: true,
    cwd: cwd || undefined,
    autoResume: undefined,
  });
  // The app is about to close, and nothing can be noted any more.
  if (!memory().entries[sessionId]?.stopped) return;
  try {
    await memory().flush();
    // Also without a session here: the page can have been loaded again.
    await endProgram(sessionId, ptyApi);
  } catch (error) {
    memory().remember(sessionId, {
      stopped: before?.stopped,
      cwd: before?.cwd,
      autoResume: before?.autoResume,
    });
    // The user hears of the first failure; this one is tried again later.
    memory()
      .flush()
      .catch((failure) => console.warn("still noted as stopped", failure));
    throw error;
  }
  letGo(sessionId, registry);
}

/**
 * Returns false when a shell runs that the user did not agree to end, or text
 * would be lost that they have not given up.
 */
async function closeApplication(
  agreed: string[],
  losesText: () => boolean,
  ptyApi: PtyApi,
  registry: FindRegistry,
  destroyWindow: () => Promise<void>,
): Promise<boolean> {
  const sessions = () => useTerminalStore.getState().sessions;
  const stay = () => {
    useCloseRequestStore.getState().setAllowExit(false);
    useSessionMemory.getState().thaw();
    const endQuiet = beQuiet();
    useUiStore.getState().setQuitting(false);
    endQuiet();
  };
  const ended: string[] = [];
  // No shell starts any more, not even while the last answers come in.
  useUiStore.getState().setQuitting(true);
  try {
    // What the user stopped is noted before nothing can be noted any more.
    await closesSettled();
    // Ending the programs must not look like the user ended them.
    await freezeSessions();
    const runs = runningTerminals(sessions());
    if (losesText() || runs.some((id) => !agreed.includes(id))) {
      stay();
      return false;
    }
    for (const id of Object.keys(sessions())) {
      await endProgram(id, ptyApi);
      ended.push(id);
    }
    await closesSettled();
    // The user could go on writing until now.
    if (losesText()) {
      ended.forEach(keepEnded);
      stay();
      return false;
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

export function executeClose(
  request: CloseRequest,
  deps: ExecuteCloseDeps = {},
): Promise<void> {
  const closing = close(request, deps);
  return request.kind === "application" ? closing : noteUnderWay(closing);
}

/** Ends what runs in a terminal until the user goes on with it. */
export function stopTerminal(
  sessionId: string,
  deps: ExecuteCloseDeps = {},
  within?: string,
): Promise<void> {
  const registry = () =>
    deps.registry ?? getDefaultTerminalRuntimeRegistryIfInitialized();
  return noteUnderWay(
    inTurn(sessionId, () =>
      whileStopping(sessionId, () =>
        stop(sessionId, deps.ptyApi ?? tauriPtyApi, registry, within),
      ),
    ),
  );
}

/**
 * The same for all terminals of a workspace, at once. Only those are stopped
 * that the user agreed to and that are still in it. When one fails, the others
 * are stopped anyway.
 */
export async function stopWorkspace(
  workspaceId: string,
  agreed: string[],
  deps: ExecuteCloseDeps = {},
): Promise<void> {
  const workspace = useWorkspaceStore.getState().getWorkspace(workspaceId);
  if (!workspace) return;
  const results = await Promise.allSettled(
    collectTerminals(parseRoot(workspace.rootJson))
      // The others can be gone on with meanwhile.
      .filter((leaf) => agreed.includes(leaf.id) && canStop(leaf))
      .map(({ id }) => stopTerminal(id, deps, workspaceId)),
  );
  const failed = results.find((result) => result.status === "rejected");
  if (failed) throw failed.reason;
}

async function close(
  request: CloseRequest,
  deps: ExecuteCloseDeps,
): Promise<void> {
  const ptyApi = deps.ptyApi ?? tauriPtyApi;
  const registry = () =>
    deps.registry ?? getDefaultTerminalRuntimeRegistryIfInitialized();
  const losesText = () => textAtRisk(request).length > 0;

  switch (request.kind) {
    case "terminal": {
      const { sessionId } = request;
      if (!findTerminal(useWorkspaceStore.getState().workspaces, sessionId)) {
        throw new Error(`terminal not found: ${sessionId}`);
      }
      await inTurn(sessionId, async () => {
        // It can have been closed while this waited.
        const { workspaces } = useWorkspaceStore.getState();
        if (findTerminal(workspaces, sessionId)) {
          await closeTerminal(request, ptyApi, registry);
        }
      });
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
        losesText,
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
      const { projectId, discarded: givenUp = [] } = request;
      const closed = await withFilesOff({ projectId, givenUp }, () =>
        closeWorkspaces(
          () => workspacesOf(projectId).map(({ id }) => id),
          request.terminalIds,
          losesText,
          async () => {
            await useProjectStore.getState().removeProject(projectId);
            useEditorStore.getState().dropProject(projectId);
          },
          ptyApi,
          registry,
        ),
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
      const files = { projectId: null, givenUp: request.discarded ?? [] };
      const quit = await withFilesOff(files, () =>
        closeApplication(
          request.terminalIds,
          losesText,
          ptyApi,
          registry,
          async () => deps.destroyWindow?.(),
        ),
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
