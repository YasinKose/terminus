import { useLayoutEffect, useState } from "react";
import { useUiStore } from "@/features/ui/uiStore";
import { arrange, MIN_CODE, MIN_TERMINALS } from "./arrange";
import { useEditorStore } from "./editorStore";

/** The 22rem of `WorkbenchPanel`. */
const PANEL_WIDTH = 352;

type Room = {
  /** Over the terminals, not beside them. */
  covers: boolean;
  width: number;
  minWidth: number;
  maxWidth: number;
  /** For now. `keepWidth` saves it. */
  setWidth: (width: number) => void;
  keepWidth: () => void;
};

/**
 * Shares the space with the terminals and the side panel, and closes one of
 * panel and editor when there is not enough. Only for the open editor.
 */
export function useRoom(): Room {
  /** 0 until it is known. */
  const [space, setSpace] = useState(0);
  const [chosen, setChosen] = useState<number | null>(null);
  const share = useEditorStore((s) => s.share);
  const openedLast = useEditorStore((s) => s.openedLast);
  const hasPanel = useUiStore((s) => s.sidePanel !== null);
  const panelHoldsWork = useUiStore((s) => s.panelHoldsWork);

  useLayoutEffect(() => {
    const main = document.getElementById("workspace-main");
    if (!main) return;
    const measure = () => {
      // Nothing has a size while the window is hidden.
      if (main.clientWidth > 0) setSpace(main.clientWidth);
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(main);
    return () => observer.disconnect();
  }, []);

  const panel = hasPanel ? Math.min(PANEL_WIDTH, space) : 0;
  const room = space - panel;
  const { gives, tree, covers, width } =
    space > 0
      ? arrange({
          space,
          share: chosen ?? share,
          // Until there is a tree. What the user wants stays noted.
          wantsTree: false,
          panel,
          panelHoldsWork,
          openedLast,
        })
      : { gives: null, tree: false, covers: false, width: MIN_CODE };

  // Before anything is drawn, so that nobody sees both.
  useLayoutEffect(() => {
    if (gives === "panel") useUiStore.getState().setSidePanel(null);
    if (gives === "editor") useEditorStore.getState().setOpen(false);
  }, [gives]);

  useLayoutEffect(() => {
    const now = useEditorStore.getState();
    if (now.covers !== covers || now.showsTree !== tree) {
      useEditorStore.setState({ covers, showsTree: tree });
    }
    // The divider is gone, and with it the end of the dragging.
    if (covers) setChosen(null);
  }, [covers, tree]);
  useLayoutEffect(
    () => () => useEditorStore.setState({ covers: false, showsTree: false }),
    [],
  );

  const shown = Math.round(width);
  return {
    covers,
    width: shown,
    minWidth: MIN_CODE,
    maxWidth: Math.max(MIN_CODE, room - MIN_TERMINALS),
    setWidth: (next) => {
      if (room > 0) setChosen(Math.max(0, next) / room);
    },
    keepWidth: () => {
      if (chosen === null) return;
      useEditorStore.getState().setShare(shown / room);
      setChosen(null);
    },
  };
}
