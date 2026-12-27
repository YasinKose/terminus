import { flushSync } from "react-dom";
import { shownTerminal } from "@/features/notifications/goToTerminal";
import { focusTerminal } from "@/features/terminal/focusTerminal";
import { requestCloseTab, useEditorStore } from "./editorStore";
import { chosenTab, focusArea, focusCode, focusTab } from "./focusCode";
import { isInEditor } from "./keys";

/** The tabs stay, and what the user types is for their terminal again. */
export function closeEditor(): void {
  // Drawn at once: a terminal behind the editor cannot get the keyboard.
  flushSync(() => useEditorStore.getState().setOpen(false));
  const paneId = shownTerminal();
  if (paneId) focusTerminal(paneId);
}

export function toggleEditor(): void {
  const { isOpen, setOpen } = useEditorStore.getState();
  if (isOpen) {
    closeEditor();
    return;
  }
  setOpen(true);
  focusCode();
}

/**
 * After a tab was closed. Not to the terminal, even without another tab: the
 * same key pressed once more would close that.
 */
function keepKeyboard(): void {
  const next = chosenTab();
  if (!next) {
    focusArea();
    return;
  }
  // First to the tab, as a picture has no code.
  focusTab(next);
  focusCode();
}

/** Closes the chosen tab, or the area when it has none. */
export function closeChosenTab(): void {
  const tabId = chosenTab();
  if (!tabId) {
    closeEditor();
    return;
  }
  requestCloseTab(tabId);
  // Otherwise its text is not saved.
  if (chosenTab() !== tabId) keepKeyboard();
}

/** With the button on a tab, by mouse or by key. */
export function closeTab(id: string, button: Element): void {
  const before = chosenTab();
  const focused = document.activeElement;
  requestCloseTab(id);
  const isClosed = useEditorStore.getState().tabs.every((tab) => tab.id !== id);
  const isLost =
    focused === button || (chosenTab() !== before && isInEditor(focused));
  if (isClosed && isLost) keepKeyboard();
}
