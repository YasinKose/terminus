import { toast } from "sonner";
import { getPaneInFront, useAttentionStore } from "@/features/notifications/attention";
import { findTerminal } from "@/features/notifications/findTerminal";
import {
  openTerminal,
  previousTerminal,
} from "@/features/notifications/openTerminal";
import {
  createTerminalLeaf,
  type PaneNode,
  type SplitDirection,
  type TerminalLeaf,
  type TreeResult,
} from "@/features/panes/model";
import { commitDrag, type DragState } from "@/features/panes/PaneDragController";
import { parseRoot } from "@/features/panes/parseRoot";
import {
  appendPane,
  collectTerminalIds,
  collectTerminals,
  collectVisibleIds,
  removePane,
  renameTerminal,
  setInitialCwd,
  setPaneHidden,
  splitPane,
} from "@/features/panes/tree";
import { useProjectStore } from "@/features/projects/projectStore";
import { quietly } from "@/features/terminal/mayTakeKeyboard";
import { resolveSplitCwd } from "@/features/terminal/splitCwd";
import { offersStop, startAgain } from "@/features/terminal/stopped";
import { revealTerminals, useUiStore } from "@/features/ui/uiStore";
import {
  activePaneOf,
  changeLayout,
  currentPane,
  isClosing,
  openWorkspace,
  toRecord,
  updateLayout,
} from "@/features/workspaces/layout";
import { useWorkspaceStore } from "@/features/workspaces/workspaceStore";
import i18n from "@/i18n";
import type { WorkspaceView } from "@/lib/tauri/contracts";
import { useCloseRequestStore } from "@/stores/closeRequestStore";
import { currentSessionTitle } from "./sessionTitle";
import { listWaiting } from "./waitingSessions";

/** Where a terminal is, unless its whole workspace is being closed. */
function locate(
  sessionId: string,
): { workspace: WorkspaceView; leaf: TerminalLeaf; root: PaneNode } | null {
  const found = findTerminal(
    useWorkspaceStore.getState().workspaces,
    sessionId,
  );
  const root = parseRoot(found?.workspace.rootJson);
  return found && root && !isClosing(found.workspace.id)
    ? { ...found, root }
    : null;
}

function unwrap<T>(result: TreeResult<T>): T {
  if (!result.ok) throw new Error(result.error);
  return result.value;
}

/** `preferred` while it is on screen, else the first terminal that is. */
function activeIn(
  root: PaneNode | null,
  preferred: string | null,
): string | null {
  const visible = collectVisibleIds(root);
  return preferred && visible.includes(preferred)
    ? preferred
    : (visible[0] ?? null);
}

function leaveMaximised(workspaceId: string, sessionId?: string): void {
  const ui = useUiStore.getState();
  const maximised = ui.focusedPanes[workspaceId];
  if (maximised && (!sessionId || maximised === sessionId)) {
    ui.setFocusedPane(workspaceId, null);
  }
}

/** Opens a terminal beside the selected one, in the folder that one is in. */
export async function addTerminal(
  workspaceId: string,
  options: { direction?: SplitDirection; leaf?: Partial<TerminalLeaf> } = {},
): Promise<string | null> {
  const beside = currentPane(workspaceId);
  const initialCwd =
    options.leaf?.initialCwd ?? (beside ? await resolveSplitCwd(beside) : "");
  return changeLayout(async () => {
    const workspace = openWorkspace(workspaceId);
    if (!workspace) return null;
    const leaf = createTerminalLeaf(crypto.randomUUID(), {
      ...options.leaf,
      initialCwd,
    });
    const root = parseRoot(workspace.rootJson);
    const target = activePaneOf(workspace) ?? collectTerminalIds(root).at(-1);
    const next =
      root && target
        ? unwrap(
            splitPane(
              root,
              target,
              options.direction ?? "row",
              leaf,
              crypto.randomUUID(),
            ),
          )
        : leaf;
    // Otherwise the new terminal would be behind the maximised one, or behind
    // the editor.
    leaveMaximised(workspaceId);
    if (workspaceId === useWorkspaceStore.getState().activeWorkspaceId) {
      revealTerminals();
    }
    await useWorkspaceStore
      .getState()
      .saveWorkspace(toRecord(workspace, next, leaf.id));
    return leaf.id;
  });
}

/** Adds terminals to the list of a workspace; none starts before it is shown. */
export function addHiddenTerminals(
  workspaceId: string,
  leaves: TerminalLeaf[],
): Promise<void> {
  return changeLayout(async () => {
    const workspace = openWorkspace(workspaceId);
    if (!workspace) throw new Error(`workspace not found: ${workspaceId}`);
    const root = leaves.reduce<PaneNode | null>(
      (current, leaf) =>
        unwrap(
          appendPane(current, { ...leaf, hidden: true }, crypto.randomUUID()),
        ),
      parseRoot(workspace.rootJson),
    );
    await useWorkspaceStore
      .getState()
      .saveWorkspace(toRecord(workspace, root));
  });
}

/** Takes a terminal off the screen; its program goes on. */
export function hideSession(sessionId: string): Promise<void> {
  return changeLayout(async () => {
    const found = locate(sessionId);
    if (!found || found.leaf.hidden) return;
    const { workspace, root } = found;
    const next = unwrap(setPaneHidden(root, sessionId, true));
    leaveMaximised(workspace.id, sessionId);
    const active = activeIn(next, workspace.activePaneId);
    const record = toRecord(workspace, next, active);
    await quietly(() => useWorkspaceStore.getState().saveWorkspace(record));
  });
}

export const showSession = (sessionId: string) => openTerminal(sessionId);

/** Shows a terminal and lets it fill its workspace. */
export const enlargeSession = (sessionId: string) =>
  openTerminal(sessionId, { enlarges: true });

/** Back through the terminals the user came from. False: there is none. */
export async function goBack(): Promise<boolean> {
  const sessionId = previousTerminal();
  if (sessionId) await openTerminal(sessionId, { goesBack: true });
  return sessionId !== null;
}

/** A folder of its own, once "the project folder" means another project. */
async function folderAfterMove(
  leaf: TerminalLeaf,
  from: string,
  to: string,
): Promise<string> {
  if (from === to) return leaf.initialCwd;
  const project = useProjectStore
    .getState()
    .projects.find(({ id }) => id === from);
  return (
    (await resolveSplitCwd(leaf.id)) ||
    leaf.initialCwd ||
    project?.canonicalPath ||
    ""
  );
}

/** Moves a terminal without changing what is on screen elsewhere. */
export function moveSession(
  sessionId: string,
  workspaceId: string,
): Promise<void> {
  return changeLayout(async () => {
    const store = useWorkspaceStore.getState();
    const found = locate(sessionId);
    const target = openWorkspace(workspaceId);
    if (!found || !target || found.workspace.id === workspaceId) return;
    const { workspace: source, root, leaf } = found;
    const initialCwd = await folderAfterMove(
      leaf,
      source.projectId,
      target.projectId,
    );
    const rest = unwrap(removePane(root, sessionId));
    const next = unwrap(
      appendPane(
        parseRoot(target.rootJson),
        { ...leaf, initialCwd },
        crypto.randomUUID(),
      ),
    );
    leaveMaximised(source.id, sessionId);
    if (!rest) useUiStore.getState().keepWorkspaceEmpty(source.id);
    await quietly(() =>
      store.saveTwoWorkspaces(
        toRecord(source, rest, activeIn(rest, source.activePaneId)),
        toRecord(target, next, activeIn(next, target.activePaneId)),
      ),
    );
  });
}

/** Applies a finished drag of a pane header or of a row in the list. */
export async function dropSession(drag: DragState): Promise<void> {
  if (drag.status !== "dragging" || !drag.over) return;
  const { source, over } = drag;
  const fromList = source.origin === "list";
  if (fromList && over.kind === "workspace") {
    await moveSession(source.paneId, over.workspaceId);
    return;
  }
  const opened = await changeLayout(async () => {
    const store = useWorkspaceStore.getState();
    // It may have been moved or closed since the drag began.
    const from = locate(source.paneId)?.workspace;
    if (!from) return null;
    const result = commitDrag(
      { ...drag, source: { ...source, workspaceId: from.id } },
      Object.fromEntries(
        store.workspaces.map(({ id, rootJson }) => [id, parseRoot(rootJson)]),
      ),
    );
    if (!result.ok) throw new Error(result.error);
    if (result.kind === "noop") return null;
    const paneId = result.activePaneId;
    const show = (root: PaneNode) => unwrap(setPaneHidden(root, paneId, false));

    if (result.kind === "same-workspace") {
      if (!result.root) return null;
      await store.saveWorkspace(toRecord(from, show(result.root), paneId));
      leaveMaximised(from.id);
      return null;
    }
    const target = openWorkspace(result.destWorkspaceId);
    const leaf = locate(paneId)?.leaf;
    if (!target || !leaf) return null;
    const initialCwd = await folderAfterMove(
      leaf,
      from.projectId,
      target.projectId,
    );
    const root = unwrap(
      setInitialCwd(show(result.destRoot), paneId, initialCwd),
    );
    if (fromList && !result.sourceRoot) {
      useUiStore.getState().keepWorkspaceEmpty(from.id);
    }
    await store.saveTwoWorkspaces(
      toRecord(
        from,
        result.sourceRoot,
        activeIn(result.sourceRoot, from.activePaneId),
      ),
      toRecord(target, root, paneId),
    );
    leaveMaximised(from.id);
    leaveMaximised(target.id);
    return target;
  });
  if (opened) {
    await useProjectStore
      .getState()
      .selectWorkspace(opened.projectId, opened.id);
  }
}

export async function renameSession(
  sessionId: string,
  title: string,
): Promise<void> {
  const workspace = locate(sessionId)?.workspace;
  if (!workspace) return;
  await updateLayout(workspace.id, (root) =>
    renameTerminal(root, sessionId, title),
  );
}

/** Goes to a stopped terminal and starts its shell. */
export async function continueSession(sessionId: string): Promise<void> {
  await openTerminal(sessionId);
  const { activeWorkspaceId } = useWorkspaceStore.getState();
  // The user can have gone somewhere else meanwhile.
  if (!activeWorkspaceId || currentPane(activeWorkspaceId) !== sessionId) return;
  const found = locate(sessionId);
  if (found) startAgain(sessionId, found.workspace.projectId);
}

/** Asks first, like every other way to close a terminal. */
export function requestCloseSession(
  sessionId: string,
  { stops = false } = {},
): void {
  const found = locate(sessionId);
  if (!found) return;
  useCloseRequestStore.getState().requestClose({
    kind: "terminal",
    sessionId,
    workspaceId: found.workspace.id,
    projectId: found.workspace.projectId,
    title: currentSessionTitle(found.leaf),
    ...(stops ? { stops } : {}),
  });
}

/** The same for a workspace and all its terminals, hidden ones included. */
export function requestCloseWorkspace(
  workspaceId: string,
  { stops = false } = {},
): void {
  const workspace = openWorkspace(workspaceId);
  if (!workspace) return;
  const leaves = collectTerminals(parseRoot(workspace.rootJson));
  if (stops && !leaves.some(offersStop)) {
    toast.info(i18n.t("workspaces.nothingToStop"));
    return;
  }
  useCloseRequestStore.getState().requestClose({
    kind: "workspace",
    workspaceId,
    projectId: workspace.projectId,
    name: workspace.name,
    terminalIds: leaves.map(({ id }) => id),
    ...(stops ? { stops } : {}),
  });
}

/** Where "next waiting" has been in this round, as questions stay open. */
let visited: string[] = [];

/** The most urgent waiting terminal the user has not been to in this round. */
export function nextWaitingSession(): string | null {
  // The command palette may still be open over it.
  const here = getPaneInFront();
  const attention = useAttentionStore.getState();
  const waiting = listWaiting(
    useWorkspaceStore.getState().workspaces,
    attention.waiting,
    attention.since,
  ).map(({ leaf }) => leaf.id);
  const elsewhere = waiting.filter((id) => id !== here);
  visited = waiting.filter((id) => id === here || visited.includes(id));
  const next = elsewhere.find((id) => !visited.includes(id));
  if (!next) visited = [];
  const target = next ?? elsewhere[0] ?? null;
  if (target) visited.push(target);
  return target;
}
