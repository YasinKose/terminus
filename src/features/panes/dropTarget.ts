import type { Edge } from "./model";
import { hitTestDropZone, type DragTarget } from "./PaneDragController";

type Box = { left: number; top: number; width: number; height: number };

export function nearestEdge(clientX: number, clientY: number, box: Box): Edge {
  const x = (clientX - box.left) / (box.width || 1);
  const y = (clientY - box.top) / (box.height || 1);
  const distances: [Edge, number][] = [
    ["left", x],
    ["right", 1 - x],
    ["top", y],
    ["bottom", 1 - y],
  ];
  return distances.reduce((best, next) => (next[1] < best[1] ? next : best))[0];
}

/** What is under the pointer. A row from the list has no place to swap with. */
export function dropTargetAt(
  clientX: number,
  clientY: number,
  { edgesOnly = false }: { edgesOnly?: boolean } = {},
): DragTarget | null {
  const element = document.elementFromPoint(clientX, clientY);
  const workspaceId = element
    ?.closest("[data-workspace-drop-id]")
    ?.getAttribute("data-workspace-drop-id");
  if (workspaceId) return { kind: "workspace", workspaceId };

  const pane = element?.closest("[data-pane-id]");
  const paneId = pane?.getAttribute("data-pane-id");
  if (!pane || !paneId) return null;
  const box = pane.getBoundingClientRect();
  const zone = (edgesOnly ? nearestEdge : hitTestDropZone)(
    clientX,
    clientY,
    box,
  );
  return { kind: "pane", paneId, zone };
}
