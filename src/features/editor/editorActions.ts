import { flushSync } from "react-dom";
import { shownTerminal } from "@/features/notifications/goToTerminal";
import { focusTerminal } from "@/features/terminal/focusTerminal";
import { requestCloseTab, useEditorStore } from "./editorStore";
import { chosenTab, focusCode, focusTab } from "./focusCode";

export function focusShownTerminal(): void {
  const paneId = shownTerminal();
  if (paneId) focusTerminal(paneId);
}

/** The tabs stay, and what the user types is for their terminal again. */
export function closeEditor(): void {
  // Drawn at once: a terminal behind the editor cannot get the keyboard.
  flushSync(() => useEditorStore.getState().setOpen(false));
  focusShownTerminal();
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

/** Closes the chosen tab, or the area when it has none. */
export function closeChosenTab(): void {
  const tabId = chosenTab();
  if (!tabId) {
    closeEditor();
    return;
  }
  requestCloseTab(tabId);
  const next = chosenTab();
  // Its text is not saved.
  if (next === tabId) return;
  if (!next) {
    focusShownTerminal();
    return;
  }
  // A picture has no code. Then the next press still is for the editor.
  focusTab(next);
  focusCode();
}
