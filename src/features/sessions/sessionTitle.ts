import i18n from "@/i18n";
import type { TerminalLeaf } from "@/features/panes/model";
import {
  useTerminalStore,
  type TerminalSessionView,
} from "@/features/terminal/terminalStore";
import { useSessionMemory, type SessionMemory } from "./sessionMemory";

/**
 * The name shown everywhere: the user's own, then what the program calls
 * itself, then for a terminal that did not start yet what it was called before.
 */
export function sessionTitle(
  leaf: Pick<TerminalLeaf, "titleOverride" | "tmuxSession">,
  session: Pick<TerminalSessionView, "title" | "fallbackTitle"> | undefined,
  memory: SessionMemory | undefined,
): string {
  const automatic =
    session && session.title !== session.fallbackTitle
      ? session.title.trim()
      : null;
  return (
    leaf.titleOverride?.trim() ||
    automatic ||
    // Also while its Claude session is only offered, not running yet.
    (!session || memory?.claude ? memory?.title : null) ||
    (leaf.tmuxSession ? `tmux: ${leaf.tmuxSession}` : null) ||
    i18n.t("terminal.defaultTitle")
  );
}

export function currentSessionTitle(
  leaf: Pick<TerminalLeaf, "id" | "titleOverride" | "tmuxSession">,
): string {
  return sessionTitle(
    leaf,
    useTerminalStore.getState().sessions[leaf.id],
    useSessionMemory.getState().entries[leaf.id],
  );
}
