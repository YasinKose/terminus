import { useAttentionStore } from "@/features/notifications/attention";
import {
  listTerminals,
  type KnownTerminal,
} from "@/features/sessions/everyTerminal";
import { workState } from "@/features/sessions/rowState";
import { getDefaultTerminalRuntimeRegistryIfInitialized } from "@/features/terminal/runtime";
import { useSessionMemory } from "@/features/sessions/sessionMemory";
import { isStopped } from "@/features/terminal/stopped";
import { useTerminalStore } from "@/features/terminal/terminalStore";
import { useUiStore } from "@/features/ui/uiStore";
import { currentPane } from "@/features/workspaces/layout";
import { useWorkspaceStore } from "@/features/workspaces/workspaceStore";
import type { OpenTerminal } from "@/lib/tauri/claude";
import { foldCase } from "@/lib/utils/foldCase";

const MAX_WORDS = 12;
const MIN_WORD_LENGTH = 3;
const MAX_WORD_LENGTH = 40;

/** The words to count in the output; long ones say most about what is meant. */
export function wordsOf(request: string): string[] {
  const words = foldCase(request.normalize("NFC"))
    .split(/[^\p{L}\p{M}\p{N}]+/u)
    .filter(
      ({ length }) => length >= MIN_WORD_LENGTH && length <= MAX_WORD_LENGTH,
    );
  return [...new Set(words)]
    .sort((a, b) => b.length - a.length)
    .slice(0, MAX_WORDS);
}

/**
 * Where the project is on this computer says nothing about a terminal. Of a
 * folder outside it only the name is told.
 */
export function folderInside(cwd: string, root: string | undefined): string {
  const parts = cwd.split(/[/\\]+/).filter(Boolean);
  const rootParts = (root ?? "").split(/[/\\]+/).filter(Boolean);
  // Windows takes "c:\Shop" and "C:\shop" for the same.
  const fold = (part: string | undefined) =>
    /^[a-z]:$/i.test(rootParts[0] ?? "") ? part?.toLowerCase() : part;
  const isInside =
    rootParts.length > 0 &&
    rootParts.every((part, i) => fold(parts[i]) === fold(part));
  if (!isInside) return `…/${parts.at(-1) ?? ""}`;
  return parts.slice(rootParts.length).join("/") || ".";
}

function describe(
  terminal: KnownTerminal,
  current: string | null,
): Omit<OpenTerminal, "hits"> {
  const { sessionId: id, title, claude, leaf, workspace, project } = terminal;
  const { waiting, since, programs } = useAttentionStore.getState();
  const session = useTerminalStore.getState().sessions[id];
  const kept = useSessionMemory.getState().entries[id]?.cwd;
  const cwd = session?.cwd ?? kept ?? leaf.initialCwd;
  return {
    id,
    title,
    project: project?.displayName ?? "",
    workspace: workspace.name,
    folder: cwd ? folderInside(cwd, project?.canonicalPath) : null,
    program: session?.foregroundProcessTitle ?? null,
    state: workState(session, waiting[id], programs[id], isStopped(id)),
    since: since[id] ?? programs[id]?.since ?? null,
    // The user was told that Claude gets the questions, not how programs end.
    message: programs[id]?.state === "blocked" ? programs[id].message : null,
    hidden: Boolean(leaf.hidden),
    current: id === current,
    claudeId: claude ?? null,
  };
}

/**
 * What Claude gets to know: also the names that programs give their terminals
 * and what they ask, but of the output only how often it has the words.
 */
export async function describeTerminals(
  words: string[],
): Promise<OpenTerminal[]> {
  const { activeWorkspaceId } = useWorkspaceStore.getState();
  // Not `shownTerminal()`: that is also one that the finder only shows.
  const isInSight = activeWorkspaceId && !useUiStore.getState().jira;
  const current = isInSight ? currentPane(activeWorkspaceId) : null;
  const registry = getDefaultTerminalRuntimeRegistryIfInitialized();
  const described: OpenTerminal[] = [];
  for (const terminal of listTerminals()) {
    const runtime = registry?.get(terminal.sessionId);
    const hits = runtime?.countWords(words) ?? [];
    described.push({ ...describe(terminal, current), hits });
    // Output goes on between two terminals.
    if (runtime) await new Promise((resolve) => setTimeout(resolve));
  }
  return described;
}
