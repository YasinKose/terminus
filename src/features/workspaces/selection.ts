import { parseRoot } from "@/features/panes/parseRoot";
import { collectVisibleIds } from "@/features/panes/tree";
import type { WorkspaceRecord } from "@/lib/tauri/contracts";

let selections = 0;

/**
 * Counts what the user goes to: a workspace, a pane or a terminal. A wish that
 * had to wait can tell from it that the user has gone somewhere else since.
 */
export function noteSelection(): number {
  selections += 1;
  return selections;
}

export function lastSelection(): number {
  return selections;
}

/** A pane the user went to; saving that can wait behind other changes. */
export type PaneWish = {
  paneId: string;
  /** The saved layout has another one, though the store shows this one. */
  unsaved: boolean;
};

const wishes = new Map<string, PaneWish>();

export function wishPane(workspaceId: string, paneId: string): PaneWish {
  const unsaved = wishes.get(workspaceId)?.unsaved ?? false;
  const wish = { paneId, unsaved };
  wishes.set(workspaceId, wish);
  return wish;
}

export function wishedPane(workspaceId: string): PaneWish | undefined {
  return wishes.get(workspaceId);
}

/** Leaves a later one alone. */
export function endWish(workspaceId: string, wish: PaneWish): void {
  if (wishes.get(workspaceId) === wish) wishes.delete(workspaceId);
}

/** The pane to show as selected; null when the user went to no other one. */
export function wishedInstead({
  id,
  activePaneId,
  rootJson,
}: Pick<WorkspaceRecord, "id" | "activePaneId" | "rootJson">): string | null {
  const paneId = wishes.get(id)?.paneId;
  if (!paneId || paneId === activePaneId) return null;
  return collectVisibleIds(parseRoot(rootJson)).includes(paneId)
    ? paneId
    : null;
}

/** A change that began earlier must not take the user back to another pane. */
export function keepWish(saved: WorkspaceRecord): WorkspaceRecord {
  const activePaneId = wishedInstead(saved);
  const wish = wishes.get(saved.id);
  if (!activePaneId || !wish) return saved;
  wish.unsaved = true;
  return { ...saved, activePaneId };
}
