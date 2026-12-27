import { flushSync } from "react-dom";
import { passKeyboardTo } from "@/components/ui/overlay-mark";
import { shownTerminal } from "@/features/notifications/goToTerminal";
import { focusTerminal } from "@/features/terminal/focusTerminal";
import { whoHasKeyboard } from "@/lib/utils/keyboardPlace";
import { requestCloseTab, useEditorStore } from "./editorStore";
import {
  chosenTab,
  focusCode,
  focusEditor,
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
  if (isOpen) {
    closeEditor();
    return;
  }
  setOpen(true);
  focusCode();
}

/**
 * Closes the chosen tab, or the area when it has none. After a tab the keyboard
 * stays in the area: in a terminal, the same key pressed once more would close
 * that.
 */
export function closeChosenTab(): void {
  const tabId = chosenTab();
  if (!tabId) {
    closeEditor();
    return;
  }
  requestCloseTab(tabId);
  // Otherwise its text is not saved.
  if (chosenTab() !== tabId) focusEditor();
}

/** With the button on a tab, by mouse or by key. */
export function closeTab(id: string, button: Element): void {
  const before = chosenTab();
  const focused = whoHasKeyboard();
  requestCloseTab(id);
  const isClosed = useEditorStore.getState().tabs.every((tab) => tab.id !== id);
  const isLost =
    focused === button || (chosenTab() !== before && isInEditor(focused));
  if (isClosed && isLost) focusEditor();
}
