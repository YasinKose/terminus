import { useLayoutEffect, useRef, useState } from "react";
import { useUiStore } from "@/features/ui/uiStore";
import {
  arrange,
  MIN_CODE,
  MIN_TERMINALS,
  TREE_WIDTH,
  type Arrangement,
} from "./arrange";
import { useEditorStore } from "./editorStore";

/** The 22rem of `WorkbenchPanel`. */
const PANEL_WIDTH = 352;

type Room = {
  /** The tree is wanted and has room beside the code. */
  showsTree: boolean;
  /** It would have, if it was wanted. */
  hasTreeRoom: boolean;
  /** Over the terminals, not beside them. */
  covers: boolean;
  width: number;
  minWidth: number;
  maxWidth: number;
  /** The one of now, also when it was not drawn yet. */
  currentWidth: () => number;
  /** For now. `keepWidth` saves it. */
  setWidth: (width: number) => void;
  keepWidth: () => void;
};

/**
 * Shares the space with the terminals and the side panel, and closes one of
 * panel and editor when there is not enough. Only for the open editor.
 */
export function useRoom(wantsTree: boolean): Room {
  /** 0 until it is known. */
  const [space, setSpace] = useState(0);
  const [chosen, setChosen] = useState<number | null>(null);
  // Several events can come before the next drawing, and each of them needs
  // what the one before it chose.
  const chosenRef = useRef<number | null>(null);
  const choose = (next: number | null) => {
    chosenRef.current = next;
    setChosen(next);
  };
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
  const arrangeWith = (
    wanted: number | null,
    hasTree = wantsTree,
  ): Arrangement =>
    space > 0
      ? arrange({
          space,
          share: wanted,
          wantsTree: hasTree,
          panel,
          panelHoldsWork,
          openedLast,
        })
      : { gives: null, tree: false, covers: false, width: MIN_CODE };
  const { gives, tree, covers, width } = arrangeWith(chosen ?? share);
  const currentWidth = () => {
    const newest = chosenRef.current ?? useEditorStore.getState().share;
    return Math.round(arrangeWith(newest).width);
  };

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
    if (covers) choose(null);
  }, [covers, tree]);
  useLayoutEffect(
    () => () => useEditorStore.setState({ covers: false, showsTree: false }),
    [],
  );

  const minWidth = MIN_CODE + (tree ? TREE_WIDTH : 0);
  return {
    showsTree: tree,
    hasTreeRoom: arrangeWith(null, true).tree,
    covers,
    width: Math.round(width),
    minWidth,
    maxWidth: Math.max(minWidth, room - MIN_TERMINALS),
    currentWidth,
    setWidth: (next) => {
      if (room > 0) choose(Math.max(0, next) / room);
    },
    keepWidth: () => {
      if (chosenRef.current === null) return;
      useEditorStore.getState().setShare(currentWidth() / room);
      choose(null);
    },
  };
}
