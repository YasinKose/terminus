import { useLayoutEffect } from "react";
import { useUiStore } from "./uiStore";

/** For a side panel: something was begun in it that would be lost with it. */
export function usePanelHoldsWork(holdsWork: boolean): void {
  useLayoutEffect(() => {
    if (!holdsWork) return;
    const { setPanelHoldsWork } = useUiStore.getState();
    setPanelHoldsWork(true);
    return () => setPanelHoldsWork(false);
  }, [holdsWork]);
}
