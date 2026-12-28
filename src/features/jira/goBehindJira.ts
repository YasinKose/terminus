import { useOverlays } from "@/components/ui/overlay-mark";
import { shownTerminal } from "@/features/notifications/goToTerminal";
import { focusTerminal } from "@/features/terminal/focusTerminal";
import { mayTakeKeyboard } from "@/features/terminal/mayTakeKeyboard";
import { revealTerminals, useUiStore } from "@/features/ui/uiStore";

/**
 * Around the choice of a workspace or project, also of the one that is behind
 * Jira already. A terminal takes the keyboard when it is selected, and that one
 * was before it came in sight. Without Jira it only selects: who does not want
 * an editor over the terminals either calls `revealTerminals()` in `select`.
 */
export async function goBehindJira<T>(select: () => Promise<T>): Promise<T> {
  if (!useUiStore.getState().jira) return select();
  const before = document.activeElement;
  revealTerminals();
  try {
    return await select();
  } finally {
    const now = document.activeElement ?? document.body;
    // Not when the user has gone somewhere else meanwhile.
    const isFree = now === document.body || now === before;
    const isInFront = useOverlays.getState().open === 0 && mayTakeKeyboard();
    const paneId = shownTerminal();
    if (isFree && isInFront && paneId) focusTerminal(paneId);
  }
}
