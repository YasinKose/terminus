import { useEffect } from "react";
import { useOverlays } from "@/components/ui/overlay-mark";
import { useEditorStore } from "@/features/editor/editorStore";
import {
  focusCode,
  focusEditor,
  hadKeyboard,
} from "@/features/editor/focusCode";
import { shownTerminal } from "@/features/notifications/goToTerminal";
import { useUiStore } from "@/features/ui/uiStore";
import { focusTerminal } from "./focusTerminal";

type Area = { isOpen: boolean; covers: boolean };

/** Gives the keyboard to the editor, or false when it is for the terminal. */
function giveToEditor(before: Area): boolean {
  const { isOpen, covers } = useEditorStore.getState();
  // A terminal was chosen, and is on its way.
  if (!isOpen || useUiStore.getState().previewed !== null) return false;
  // It was there, or no terminal is in sight.
  const isHome = covers || (hadKeyboard() && !before.covers);
  if (isHome) {
    focusEditor();
    return true;
  }
  // The user has just opened the area, perhaps without a file.
  return !before.isOpen && focusCode();
}

/**
 * When the last dialog or menu has closed, what the user types is for their
 * code or terminal again, unless something else has the keyboard. Radix gives
 * it back only to a button that opened a dialog, and most open by a key or a
 * menu.
 */
export function useKeyboardHome(): void {
  useEffect(() => {
    /** When the first of them opened. */
    let area: Area = useEditorStore.getState();
    return useOverlays.subscribe((now, before) => {
      if (now.from && !before.from) area = useEditorStore.getState();
      if (now.open > 0 || before.open === 0) return;
      // Radix is done with it then.
      window.setTimeout(() => {
        const isTaken =
          useOverlays.getState().open > 0 ||
          (document.activeElement ?? document.body) !== document.body;
        if (isTaken || giveToEditor(area)) return;
        const paneId = shownTerminal();
        if (paneId) focusTerminal(paneId);
      });
    });
  }, []);
}
