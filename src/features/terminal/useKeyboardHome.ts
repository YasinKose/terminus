import { useEffect } from "react";
import { useOverlays } from "@/components/ui/overlay-mark";
import { useEditorStore } from "@/features/editor/editorStore";
import { focusAgain, hadKeyboard } from "@/features/editor/focusCode";
import { focusJira } from "@/features/jira/places";
import { shownTerminal } from "@/features/notifications/goToTerminal";
import { terminalCover, useUiStore } from "@/features/ui/uiStore";
import { focusTerminal } from "./focusTerminal";

/** Whether the editor was open, and which terminal was on its way. */
type Before = { isOpen: boolean; previewed: string | null };

const look = (): Before => ({
  isOpen: useEditorStore.getState().isOpen,
  previewed: useUiStore.getState().previewed,
});

/** Gives the keyboard to the editor, or false when it is for the terminal. */
function giveToEditor(before: Before): boolean {
  const { isOpen, previewed } = look();
  const { covers } = useEditorStore.getState();
  if (!isOpen) return false;
  // Chosen since, or looked at in place of the editor. One that was on its way
  // before says nothing about where the user was.
  if (previewed !== null && (covers || previewed !== before.previewed)) {
    return false;
  }
  // It was there, the area was just opened, or no terminal is in sight.
  const isHome = covers || !before.isOpen || hadKeyboard();
  if (isHome) focusAgain();
  return isHome;
}

/**
 * When the last dialog or menu has closed, what the user types is for their
 * code, terminal, or Jira again, unless something else has it. Radix gives
 * it back only to a button that opened a dialog, and most open by a key or a
 * menu.
 */
export function useKeyboardHome(): void {
  useEffect(() => {
    /** When the first of them opened. */
    let first = look();
    return useOverlays.subscribe((now, before) => {
      if (now.from && !before.from) first = look();
      if (now.open > 0 || before.open === 0) return;
      // Radix is done with it then.
      window.setTimeout(() => {
        const { open, from } = useOverlays.getState();
        const isTaken =
          open > 0 ||
          (document.activeElement ?? document.body) !== document.body;
        if (isTaken) return;
        // Nothing behind it can have the keyboard.
        if (terminalCover() === "jira") {
          focusJira(from?.[0]);
          return;
        }
        if (giveToEditor(first)) return;
        const paneId = shownTerminal();
        if (paneId) focusTerminal(paneId);
      });
    });
  }, []);
}
