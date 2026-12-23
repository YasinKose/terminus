import { useEffect } from "react";
import { useOverlays } from "@/components/ui/overlay-mark";
import { shownTerminal } from "@/features/notifications/goToTerminal";
import { getDefaultTerminalRuntimeRegistryIfInitialized } from "./runtime";

/**
 * When the last dialog or menu has closed, what the user types is for their
 * terminal again, unless something else has the keyboard. Radix gives it back
 * only to a button that opened a dialog, and most open by a key or a menu.
 */
export function useKeyboardHome(): void {
  useEffect(
    () =>
      useOverlays.subscribe((now, before) => {
        if (now.open > 0 || before.open === 0) return;
        // Radix is done with it then.
        window.setTimeout(() => {
          const isTaken =
            useOverlays.getState().open > 0 ||
            (document.activeElement ?? document.body) !== document.body;
          const paneId = shownTerminal();
          if (isTaken || !paneId) return;
          getDefaultTerminalRuntimeRegistryIfInitialized()?.get(paneId)?.focus();
        });
      }),
    [],
  );
}
