import { useCallback, useEffect, useRef } from "react";
import type { PointerEvent as ReactPointerEvent } from "react";
import { useTranslation } from "react-i18next";
import { dropTargetAt } from "@/features/panes/dropTarget";
import type { DragSource } from "@/features/panes/PaneDragController";
import { usePaneDragStore } from "@/features/panes/paneDragStore";
import { reportError } from "@/lib/errors";
import { dropSession } from "./sessionActions";

const START_DISTANCE = 5;
/** After any of these, a click belongs to another press. */
const ENDS = ["pointerup", "pointercancel", "blur"] as const;

/** Drags a row of the list; a press without movement stays a click. */
export function useSessionDrag(
  source: Omit<DragSource, "pointerId" | "origin">,
): (event: ReactPointerEvent) => void {
  const { t } = useTranslation();
  const { paneId, workspaceId, projectId } = source;
  const stopRef = useRef<(() => void) | null>(null);

  // The row may go away under the pointer, as when its terminal is closed.
  useEffect(() => () => stopRef.current?.(), []);

  return useCallback(
    (down) => {
      if (down.button !== 0) return;
      stopRef.current?.();
      const { pointerId, clientX, clientY } = down;
      const store = usePaneDragStore.getState;
      let dragging = false;

      const move = (event: PointerEvent) => {
        if (event.pointerId !== pointerId) return;
        if (!dragging) {
          const distance = Math.hypot(
            event.clientX - clientX,
            event.clientY - clientY,
          );
          if (distance < START_DISTANCE) return;
          dragging = true;
          document.documentElement.dataset.sessionDrag = "true";
          store().beginDrag({
            paneId,
            workspaceId,
            projectId,
            pointerId,
            origin: "list",
          });
        }
        store().setOver(
          dropTargetAt(event.clientX, event.clientY, { edgesOnly: true }),
        );
      };
      const up = (event: PointerEvent) => {
        if (event.pointerId !== pointerId) return;
        if (dragging) {
          dropSession(store().drag).catch((error) =>
            reportError(t("errors.changeLayout"), error),
          );
          swallowClick();
        }
        stop();
      };
      const cancel = (event: PointerEvent) => {
        if (event.pointerId === pointerId) stop();
      };
      const key = (event: KeyboardEvent) => {
        if (event.key !== "Escape" || !dragging) return;
        event.preventDefault();
        event.stopPropagation();
        stop();
        // The button is still down, and letting go would open the terminal.
        const letGo = (end: Event) => {
          if (end instanceof PointerEvent && end.pointerId !== pointerId) return;
          for (const type of ENDS) window.removeEventListener(type, letGo);
          if (end.type === "pointerup") swallowClick();
        };
        for (const type of ENDS) window.addEventListener(type, letGo);
      };
      const stop = () => {
        window.removeEventListener("pointermove", move);
        window.removeEventListener("pointerup", up);
        window.removeEventListener("pointercancel", cancel);
        window.removeEventListener("keydown", key, true);
        delete document.documentElement.dataset.sessionDrag;
        if (dragging) store().endDrag();
        stopRef.current = null;
      };

      stopRef.current = stop;
      window.addEventListener("pointermove", move);
      window.addEventListener("pointerup", up);
      window.addEventListener("pointercancel", cancel);
      window.addEventListener("keydown", key, true);
    },
    [paneId, projectId, t, workspaceId],
  );
}

/** The browser reports a click after the button is let go over the same row. */
function swallowClick(): void {
  const swallow = (event: MouseEvent) => {
    event.preventDefault();
    event.stopPropagation();
  };
  window.addEventListener("click", swallow, { capture: true, once: true });
  setTimeout(() => window.removeEventListener("click", swallow, true), 0);
}
