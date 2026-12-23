import type { FoundTerminal } from "@/features/notifications/findTerminal";
import type { PaneNode } from "@/features/panes/model";
import { setPaneHidden } from "@/features/panes/tree";

export type PreviewLayout = {
  root: PaneNode;
  activePaneId: string;
  maximisedPaneId: string | null;
};

/**
 * Draws a workspace with the previewed terminal in it; nothing is saved. One
 * that is not on screen there is shown alone, so that the others keep their
 * size and their programs draw nothing anew. So is one that was moved to a
 * workspace whose own terminals have not started yet.
 */
export function previewLayout(
  root: PaneNode,
  { leaf, workspace }: FoundTerminal,
  maximisedPaneId: string | null,
): PreviewLayout {
  if (!workspace.initialized) {
    return {
      root: { ...leaf, hidden: false },
      activePaneId: leaf.id,
      maximisedPaneId: null,
    };
  }
  const shown = leaf.hidden ? setPaneHidden(root, leaf.id, false) : null;
  const isCovered = maximisedPaneId !== null && maximisedPaneId !== leaf.id;
  return {
    root: shown?.ok ? shown.value : root,
    activePaneId: leaf.id,
    maximisedPaneId: leaf.hidden || isCovered ? leaf.id : maximisedPaneId,
  };
}
