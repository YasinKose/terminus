export const MIN_TERMINALS = 320;
export const MIN_CODE = 360;
export const TREE_WIDTH = 220;
const MIN_BOTH = MIN_TERMINALS + MIN_CODE;

export type Arrangement = {
  /** What has to close so that the rest has room. */
  gives: "panel" | "editor" | null;
  tree: boolean;
  /** Over the terminals, not beside them. */
  covers: boolean;
  /** Of the whole area, with its tree. */
  width: number;
};

/** `room` is enough for the terminals and the code. */
function beside(
  room: number,
  share: number | null,
  wantsTree: boolean,
): Omit<Arrangement, "gives"> {
  const tree = wantsTree && room - TREE_WIDTH >= MIN_BOTH;
  const least = MIN_CODE + (tree ? TREE_WIDTH : 0);
  const width = Math.max(least, room * (share ?? 0.5));
  return {
    tree,
    covers: false,
    width: Math.min(width, room - MIN_TERMINALS),
  };
}

/**
 * Who gets how much of the space that terminals, editor, and side panel share.
 * The tree folds away first, then the one of editor and panel that was opened
 * earlier closes. Only then the editor covers the terminals.
 */
export function arrange({
  space,
  share,
  wantsTree,
  panel,
  panelHoldsWork,
  openedLast,
}: {
  space: number;
  /** Of the space without the side panel; null until the user chose one. */
  share: number | null;
  wantsTree: boolean;
  /** Width of the open side panel, 0 without one. */
  panel: number;
  /** Closing it would lose what the user has begun there. */
  panelHoldsWork: boolean;
  openedLast: "editor" | "panel";
}): Arrangement {
  const room = Math.max(0, space - panel);
  if (room >= MIN_BOTH) {
    return { gives: null, ...beside(room, share, wantsTree) };
  }
  if (panel > 0 && openedLast === "panel") {
    return { gives: "editor", tree: false, covers: false, width: 0 };
  }
  if (panel > 0 && !panelHoldsWork && space >= MIN_BOTH) {
    return { gives: "panel", ...beside(space, share, wantsTree) };
  }
  return {
    gives: null,
    tree: wantsTree && room >= MIN_CODE + TREE_WIDTH,
    covers: true,
    width: room,
  };
}
