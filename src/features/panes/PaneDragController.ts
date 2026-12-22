import type { Edge, PaneNode } from "./model";
import {
  appendPane,
  findNode,
  insertPaneAtEdge,
  removePane,
  swapPanes,
} from "./tree";

export type DropZone = Edge | "center";

export type DragTarget =
  | { kind: "pane"; paneId: string; zone: DropZone }
  | { kind: "workspace"; workspaceId: string };

export type DragSource = {
  paneId: string;
  workspaceId: string;
  projectId: string;
  pointerId: number;
  /** Dragged by its header, or as a row of the session list. */
  origin?: "pane" | "list";
};

export type DragState =
  | { status: "idle" }
  | {
      status: "dragging";
      source: DragSource;
      over: DragTarget | null;
    };

export type DragCommitResult =
  | { ok: true; kind: "noop" }
  | {
      ok: true;
      kind: "same-workspace";
      workspaceId: string;
      root: PaneNode | null;
      activePaneId: string;
    }
  | {
      ok: true;
      kind: "cross-workspace";
      sourceWorkspaceId: string;
      destWorkspaceId: string;
      sourceRoot: PaneNode | null;
      destRoot: PaneNode;
      activePaneId: string;
    }
  | { ok: false; error: string };

export function createIdleDragState(): DragState {
  return { status: "idle" };
}

export function startDrag(
  _state: DragState,
  source: DragSource,
): DragState {
  return {
    status: "dragging",
    source,
    over: null,
  };
}

export function updateDragOver(
  state: DragState,
  over: DragTarget | null,
): DragState {
  if (state.status !== "dragging") return state;
  return { ...state, over };
}

export function cancelDrag(_state: DragState): DragState {
  return createIdleDragState();
}

export function hitTestDropZone(
  clientX: number,
  clientY: number,
  rect: { left: number; top: number; width: number; height: number },
): DropZone {
  if (rect.width <= 0 || rect.height <= 0) return "center";
  const x = (clientX - rect.left) / rect.width;
  const y = (clientY - rect.top) / rect.height;
  const edge = 0.25;
  if (x < edge) return "left";
  if (x > 1 - edge) return "right";
  if (y < edge) return "top";
  if (y > 1 - edge) return "bottom";
  return "center";
}

/**
 * What a drop changes. `roots` holds the layout of every workspace; a missing
 * key means the workspace does not exist, null that it is empty.
 */
export function commitDrag(
  state: DragState,
  roots: Record<string, PaneNode | null>,
  newSplitIdFactory: () => string = () => crypto.randomUUID(),
): DragCommitResult {
  if (state.status !== "dragging" || !state.over) {
    return { ok: true, kind: "noop" };
  }
  const { source, over } = state;
  const paneId = source.paneId;
  if (
    over.kind === "pane"
      ? over.paneId === paneId
      : over.workspaceId === source.workspaceId
  ) {
    return { ok: true, kind: "noop" };
  }

  const sourceRoot = roots[source.workspaceId];
  const leaf = findNode(sourceRoot, paneId);
  if (!sourceRoot || leaf?.type !== "terminal") {
    return { ok: false, error: `source terminal not found: ${paneId}` };
  }
  const destWorkspaceId =
    over.kind === "workspace"
      ? over.workspaceId
      : findWorkspaceForPane(roots, over.paneId);
  if (!destWorkspaceId || roots[destWorkspaceId] === undefined) {
    return { ok: false, error: "destination not found" };
  }

  const sameWorkspace = destWorkspaceId === source.workspaceId;
  if (sameWorkspace && over.kind === "pane" && over.zone === "center") {
    const swapped = swapPanes(sourceRoot, paneId, over.paneId);
    if (!swapped.ok) return swapped;
    return {
      ok: true,
      kind: "same-workspace",
      workspaceId: source.workspaceId,
      root: swapped.value,
      activePaneId: paneId,
    };
  }

  const removed = removePane(sourceRoot, paneId);
  if (!removed.ok) return removed;
  const target = sameWorkspace ? removed.value : roots[destWorkspaceId];
  const inserted =
    over.kind === "pane" && over.zone !== "center" && target
      ? insertPaneAtEdge(
          target,
          over.paneId,
          over.zone,
          leaf,
          newSplitIdFactory(),
        )
      : appendPane(target, leaf, newSplitIdFactory());
  if (!inserted.ok) return inserted;

  if (sameWorkspace) {
    return {
      ok: true,
      kind: "same-workspace",
      workspaceId: source.workspaceId,
      root: inserted.value,
      activePaneId: paneId,
    };
  }
  return {
    ok: true,
    kind: "cross-workspace",
    sourceWorkspaceId: source.workspaceId,
    destWorkspaceId,
    sourceRoot: removed.value,
    destRoot: inserted.value,
    activePaneId: paneId,
  };
}

export function findWorkspaceForPane(
  roots: Record<string, PaneNode | null>,
  paneId: string,
): string | null {
  for (const [workspaceId, root] of Object.entries(roots)) {
    if (root && findNode(root, paneId)) return workspaceId;
  }
  return null;
}
