import { useProjectStore } from "@/features/projects/projectStore";
import { useSettingsStore } from "@/features/settings/settingsStore";
import { focusTerminal } from "@/features/terminal/focusTerminal";
import {
  mayTakeKeyboard,
  whileOpening,
} from "@/features/terminal/mayTakeKeyboard";
import { revealTerminals, useUiStore } from "@/features/ui/uiStore";
import { parseRoot } from "@/features/panes/parseRoot";
import { collectVisibleIds, setPaneHidden } from "@/features/panes/tree";
import {
  changeLayout,
  currentPane,
  isClosing,
  toRecord,
} from "@/features/workspaces/layout";
import { lastSelection, noteSelection } from "@/features/workspaces/selection";
import { useWorkspaceStore } from "@/features/workspaces/workspaceStore";
import { findTerminal, type FoundTerminal } from "./findTerminal";

/** It can be moved again between two looks, but not forever. */
const MAX_TRIES = 3;
const MAX_VISITED = 50;

/** Where the user was before each jump, the last one at the end. */
let visited: string[] = [];

function noteWhereFrom(to: string): void {
  const { activeWorkspaceId } = useWorkspaceStore.getState();
  const here = activeWorkspaceId ? currentPane(activeWorkspaceId) : null;
  if (!here || here === to || visited.at(-1) === here) return;
  visited = [...visited, here].slice(-MAX_VISITED);
}

/** The last one that is still open and not the current one. */
export function previousTerminal(): string | null {
  const { activeWorkspaceId, workspaces } = useWorkspaceStore.getState();
  const here = activeWorkspaceId ? currentPane(activeWorkspaceId) : null;
  while (visited.length > 0) {
    const last = visited.pop()!;
    if (last !== here && findTerminal(workspaces, last)) return last;
  }
  return null;
}

/**
 * Shows and selects a terminal wherever it is. Gives up when it was closed, or
 * when the user has selected something else meanwhile. In an editor to which
 * they have gone, they keep the keyboard. With `enlarges` it fills its workspace
 * from the start, unless it is alone there.
 */
export function openTerminal(
  sessionId: string,
  { goesBack = false, enlarges = false } = {},
): Promise<void> {
  if (!goesBack) noteWhereFrom(sessionId);
  return whileOpening(() => open(sessionId, enlarges));
}

async function open(sessionId: string, enlarges: boolean): Promise<void> {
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
      if (current) await select(current, enlarges);
      return current;
    });
    if (!found || superseded()) return;

    useSettingsStore.getState().setSettingsOpen(false);
    revealTerminals();
    const { id, projectId } = found.workspace;
    const opened = useProjectStore.getState().selectWorkspace(projectId, id);
    selection = lastSelection();
    await opened;
    if (superseded()) return;
    if (locate()?.workspace.id === id) {
      if (mayTakeKeyboard()) focusTerminal(sessionId);
      return;
    }
  }
}

async function select(
  { leaf, workspace }: FoundTerminal,
  enlarges: boolean,
): Promise<void> {
  const ui = useUiStore.getState();
  const maximised = ui.focusedPanes[workspace.id];
  // One that is to be enlarged takes its place later, or those beside them would
  // be seen for a moment.
  if (maximised && maximised !== leaf.id && !enlarges) {
    ui.setFocusedPane(workspace.id, null);
  }
  const root = parseRoot(workspace.rootJson);
  const next = root && setPaneHidden(root, leaf.id, false);
  if (!next?.ok) return;
  if (leaf.hidden || workspace.activePaneId !== leaf.id) {
    await useWorkspaceStore
      .getState()
      .saveWorkspace(toRecord(workspace, next.value, leaf.id));
  }
  // Also when the user has gone on meanwhile: it is the selected one there now.
  if (enlarges) {
    const isAlone = collectVisibleIds(next.value).length === 1;
    ui.setFocusedPane(workspace.id, isAlone ? null : leaf.id);
  }
}
