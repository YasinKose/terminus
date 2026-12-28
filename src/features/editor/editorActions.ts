import { flushSync } from "react-dom";
import { passKeyboardTo } from "@/components/ui/overlay-mark";
import { shownTerminal } from "@/features/notifications/goToTerminal";
import { useProjectStore } from "@/features/projects/projectStore";
import { focusTerminal } from "@/features/terminal/focusTerminal";
import { leaveJira, useUiStore } from "@/features/ui/uiStore";
import i18n from "@/i18n";
import { reportError } from "@/lib/errors";
import { whoHasKeyboard } from "@/lib/utils/keyboardPlace";
import { useCloseRequestStore } from "@/stores/closeRequestStore";
import {
  areFilesClosing,
  hasUnsavedText,
  tabOf,
  useEditorStore,
} from "./editorStore";
import {
  chosenTab,
  focusEditor,
  focusTab,
  forgetFocus,
} from "./focusCode";
import { isInEditor } from "./keys";

/** What the user types is for their terminal again. */
export function leaveEditor(): void {
  forgetFocus();
  passKeyboardTo(null);
  const paneId = shownTerminal();
  if (paneId) focusTerminal(paneId);
}

/** The tabs stay. */
export function closeEditor(): void {
  // Drawn at once: a terminal behind the editor cannot get the keyboard.
  flushSync(() => useEditorStore.getState().setOpen(false));
  leaveEditor();
}

export function toggleEditor(): void {
  const { isOpen, setOpen } = useEditorStore.getState();
  if (useUiStore.getState().jira) {
    // Behind Jira it is out of sight, so the user wants to see it. Drawn at
    // once: only what is in sight can get the keyboard.
    flushSync(() => {
      leaveJira();
      setOpen(true);
    });
  } else if (isOpen) {
    closeEditor();
    return;
  } else setOpen(true);
  focusEditor();
}

/** Brings a file in front of the user, whatever is on screen. */
export async function showTab(
  id: string,
  signal?: AbortSignal,
): Promise<void> {
  const tab = tabOf(id);
  if (!tab) return;
  const { activeProjectId, selectProject } = useProjectStore.getState();
  if (tab.projectId !== activeProjectId) {
    await selectProject(tab.projectId).catch((error) =>
      reportError(i18n.t("errors.selectProject"), error),
    );
  }
  if (signal?.aborted) return;
  // Drawn at once: only what is there can get the keyboard.
  flushSync(() => {
    const { selectTab, setOpen } = useEditorStore.getState();
    leaveJira();
    selectTab(id);
    setOpen(true);
  });
  focusEditor();
}

/** What comes when the user has agreed that the tab in question closes. */
let afterClosing: () => void = () => undefined;

/**
 * Closes a tab, but asks first when its text is not on the disk. The keyboard is
 * given on once the tab is gone, now or after that question.
 */
export function requestCloseTab(id: string, giveKeyboard: () => void): void {
  const tab = tabOf(id);
  if (!tab || areFilesClosing(tab.projectId)) return;
  if (!hasUnsavedText(tab)) {
    useEditorStore.getState().dropTab(id);
    giveKeyboard();
    return;
  }
  // One question at a time.
  if (useCloseRequestStore.getState().request) return;
  if (useEditorStore.getState().closingTab) return;
  afterClosing = giveKeyboard;
  useEditorStore.setState({ closingTab: id });
}

/** The question is answered, and the user gives up the text of `discarded`. */
export function closeAskedTab(discarded: string[]): void {
  const { closingTab, dropTab } = useEditorStore.getState();
  const tab = closingTab && tabOf(closingTab);
  if (!tab) return;
  // It was changed since: the question stays.
  if (hasUnsavedText(tab) && !discarded.includes(tab.id)) return;
  // Drawn at once: until the question is gone, it keeps the keyboard.
  flushSync(() => dropTab(tab.id));
  afterClosing();
}

/**
 * Closes the chosen tab, or the area when it has none. After a tab the keyboard
 * stays in the area: in a terminal, the same key pressed once more would close
 * that.
 */
export function closeChosenTab(): void {
  const tabId = chosenTab();
  if (tabId) requestCloseTab(tabId, focusEditor);
  else closeEditor();
}

/** With a key on the tab: the next one gets the keyboard. */
export function closeTabInRow(id: string): void {
  requestCloseTab(id, () => {
    const next = chosenTab();
    if (next) focusTab(next);
    else focusEditor();
  });
}

/** With the button on a tab, by mouse or by key. */
export function closeTab(id: string, button: Element): void {
  const before = chosenTab();
  const focused = whoHasKeyboard();
  const wasInEditor = isInEditor(focused);
  requestCloseTab(id, () => {
    const isLost =
      focused === button || (chosenTab() !== before && wasInEditor);
    if (isLost) focusEditor();
  });
}
