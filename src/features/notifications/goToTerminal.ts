import { useOverlays } from "@/components/ui/overlay-mark";
import { useUiStore } from "@/features/ui/uiStore";
import { currentPane } from "@/features/workspaces/layout";
import { useWorkspaceStore } from "@/features/workspaces/workspaceStore";
import i18n from "@/i18n";
import { reportError } from "@/lib/errors";
import { openTerminal } from "./openTerminal";

let choices = 0;

/** The one in front of the user, also when it was just picked. */
export function shownTerminal(): string | null {
  const { activeWorkspaceId } = useWorkspaceStore.getState();
  return (
    // It is on screen, and has the keyboard, before its place is saved.
    useUiStore.getState().previewed ??
    (activeWorkspaceId ? currentPane(activeWorkspaceId) : null)
  );
}

/** Opens the terminal that the user picked, and shows it at once. */
export function goToTerminal(sessionId: string): void {
  const choice = (choices += 1);
  const { setPreviewed } = useUiStore.getState();
  setPreviewed(sessionId);
  openTerminal(sessionId)
    .catch((error) => reportError(i18n.t("errors.openTerminal"), error))
    // Until it is really open, what was there before would come back.
    .finally(() => {
      // The user is choosing again, or has chosen another one since.
      const isChoosing =
        useUiStore.getState().finderOpen || useOverlays.getState().isNavigating;
      if (choice === choices && !isChoosing) setPreviewed(null);
    });
}
