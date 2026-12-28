import type { TerminalLeaf } from "@/features/panes/model";
import {
  useSessionMemory,
  type SessionMemory,
} from "@/features/sessions/sessionMemory";
import { useUiStore } from "@/features/ui/uiStore";
import { dropHeldKey } from "@/lib/utils/dropHeldKey";
import { useTerminalStore } from "./terminalStore";

/** From the user's word until their programs have ended. */
const beingStopped = new Set<string>();

/** How its programs end says nothing about what the user wants of them. */
export const isBeingStopped = (sessionId: string) =>
  beingStopped.has(sessionId);

export async function whileStopping(
  sessionId: string,
  stop: () => Promise<void>,
): Promise<void> {
  beingStopped.add(sessionId);
  try {
    await stop();
  } finally {
    beingStopped.delete(sessionId);
  }
}

/**
 * The user stopped it and has not gone on with it. Its mark in the memory stays
 * until a new shell runs, so that a crash before that changes nothing.
 */
export function isStopped(sessionId: string): boolean {
  return (
    useSessionMemory.getState().entries[sessionId]?.stopped === true &&
    !useTerminalStore.getState().sessions[sessionId]
  );
}

export function useIsStopped(sessionId: string): boolean {
  const marked = useSessionMemory((s) => s.entries[sessionId]?.stopped === true);
  const hasShell = useTerminalStore((s) => sessionId in s.sessions);
  return marked && !hasShell;
}

/** What was kept, for as long as a card stands where the terminal was. */
export function useStoppedMemory(sessionId: string): SessionMemory | null {
  const memory = useSessionMemory((s) => s.entries[sessionId]);
  const isGone = useTerminalStore((s) => {
    const session = s.sessions[sessionId];
    return !session || session.status === "closing";
  });
  return memory?.stopped && isGone ? memory : null;
}

/** What runs in tmux goes on there, so there is nothing to stop. */
export function canStop(leaf: TerminalLeaf): boolean {
  return !leaf.tmuxSession && !isStopped(leaf.id);
}

/** For a question or a menu: one that is ending already is left out. */
export function offersStop(leaf: TerminalLeaf): boolean {
  const session = useTerminalStore.getState().sessions[leaf.id];
  return canStop(leaf) && session?.status !== "closing";
}

/** Its pane draws a terminal again, which starts the shell. */
export function startAgain(sessionId: string, projectId: string): void {
  // A new shell would end with the old one.
  if (!isStopped(sessionId) || isBeingStopped(sessionId)) return;
  // Its field would take the keyboard from the new shell.
  const ui = useUiStore.getState();
  if (ui.terminalSearch?.sessionId === sessionId) ui.closeTerminalSearch();
  // Nor may the key that starts it go on there while it is held.
  dropHeldKey({ key: "Enter", code: "" });
  useTerminalStore.getState().ensureSession(sessionId, projectId);
}
