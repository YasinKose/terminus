import { useEffect, useState } from "react";
import { getClaudeApi } from "@/features/claude/resume";
import { nextNumber } from "@/features/claude/sessionSearch";
import { parseRoot } from "@/features/panes/parseRoot";
import { collectTerminals } from "@/features/panes/tree";
import { useProjectStore } from "@/features/projects/projectStore";
import { showSession } from "@/features/sessions/sessionActions";
import { useSessionMemory } from "@/features/sessions/sessionMemory";
import { currentSessionTitle } from "@/features/sessions/sessionTitle";
import type { TextFindings, TextMatch } from "@/features/terminal/findText";
import { getDefaultTerminalRuntimeRegistryIfInitialized } from "@/features/terminal/runtime";
import { useWorkspaceStore } from "@/features/workspaces/workspaceStore";
import type { ClaudeQuotes } from "@/lib/tauri/claude";

const MIN_LENGTH = 2;
/** Of one terminal; Cmd+F there finds the others. */
const MAX_MATCHES = 5;
const TYPING_MS = 200;
const TEXT_LENGTH = 200;
const TEXT_BEFORE = 40;

export type FoundText = {
  text: string;
  /** Where it stands in the output of the terminal, if it is there. */
  match?: TextMatch;
  /** Who wrote it in a conversation with Claude. */
  by?: "user" | "claude";
};

export type FoundTerminal = {
  sessionId: string;
  title: string;
  /** Its project and workspace. */
  place: string;
  /** Also the ones that are not listed. */
  count: number;
  /** A program draws on the whole screen and scrolls by itself. */
  wholeScreen: boolean;
  texts: FoundText[];
};

export type TerminalsSearch = {
  /** What was searched for; empty before there is a result. */
  text: string;
  found: FoundTerminal[];
};

type Candidate = Pick<FoundTerminal, "sessionId" | "title" | "place"> & {
  claude?: string;
};

/** Every terminal, those of the open project first. */
function listTerminals(): Candidate[] {
  const { projects, activeProjectId } = useProjectStore.getState();
  const memory = useSessionMemory.getState().entries;
  const isElsewhere = (projectId: string) =>
    Number(projectId !== activeProjectId);
  return [...useWorkspaceStore.getState().workspaces]
    .sort((a, b) => isElsewhere(a.projectId) - isElsewhere(b.projectId))
    .flatMap(({ name, projectId, rootJson }) => {
      const project = projects.find(({ id }) => id === projectId);
      return collectTerminals(parseRoot(rootJson)).map((leaf) => ({
        sessionId: leaf.id,
        title: currentSessionTitle(leaf),
        place: [project?.displayName, name].filter(Boolean).join(" › "),
        claude: memory[leaf.id]?.claude,
      }));
    });
}

/** A part of a long line, with the match in it. */
function shorten({ line, start }: TextMatch): string {
  const from = Math.max(0, start - TEXT_BEFORE);
  const part = line.slice(from, from + TEXT_LENGTH).trim();
  return from > 0 ? `…${part}` : part;
}

function describe(
  { sessionId, title, place }: Candidate,
  screen: TextFindings | null | undefined,
  said: ClaudeQuotes | undefined,
): FoundTerminal | null {
  const wholeScreen = screen?.wholeScreen ?? false;
  const about = { sessionId, title, place, wholeScreen };
  const hasScreen = screen != null && screen.count > 0;
  // Both can have the same text. The output can be scrolled to, but on a whole
  // screen it is only the last part of the conversation.
  if (said && (wholeScreen || !hasScreen)) {
    return {
      ...about,
      count: said.count,
      texts: said.quotes.map(({ text, fromUser }) => ({
        text,
        by: fromUser ? ("user" as const) : ("claude" as const),
      })),
    };
  }
  if (!hasScreen) return null;
  return {
    ...about,
    count: screen.count,
    texts: screen.matches.map((match) => ({ text: shorten(match), match })),
  };
}

/** Searches while the user types; `text` is what was typed. */
export function useTerminalsSearch(text: string): TerminalsSearch & {
  searching: boolean;
} {
  const wanted = text.trim();
  const [result, setResult] = useState<TerminalsSearch>({ text: "", found: [] });
  const [searching, setSearching] = useState(false);

  useEffect(() => {
    if (wanted.length < MIN_LENGTH) {
      setResult({ text: "", found: [] });
      setSearching(false);
      return;
    }
    let stopped = false;
    setSearching(true);

    const search = async () => {
      const candidates = listTerminals();
      const claudeIds = candidates.flatMap(({ claude }) => claude ?? []);
      const conversations: Promise<Record<string, ClaudeQuotes>> =
        claudeIds.length > 0
          ? getClaudeApi()
              .findText(nextNumber(), claudeIds, wanted)
              .catch((error) => {
                console.warn("could not search the conversations", error);
                return {};
              })
          : Promise.resolve({});

      const registry = getDefaultTerminalRuntimeRegistryIfInitialized();
      const screens = new Map<string, TextFindings | null>();
      for (const { sessionId } of candidates) {
        const runtime = registry?.get(sessionId);
        if (!runtime) continue;
        screens.set(sessionId, runtime.findText(wanted, MAX_MATCHES));
        // Typing and output go on between two terminals.
        await new Promise((resolve) => setTimeout(resolve));
        if (stopped) return;
      }
      const said = await conversations;
      if (stopped) return;
      setResult({
        text: wanted,
        found: candidates.flatMap(
          (candidate) =>
            describe(
              candidate,
              screens.get(candidate.sessionId),
              candidate.claude ? said[candidate.claude] : undefined,
            ) ?? [],
        ),
      });
      setSearching(false);
    };

    const timer = setTimeout(() => void search(), TYPING_MS);
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [wanted]);

  // Ends a search that is still reading conversations.
  useEffect(
    () => () => {
      getClaudeApi()
        .findText(nextNumber(), [], "")
        .catch(() => undefined);
    },
    [],
  );

  return { ...result, searching };
}

/** Shows a terminal and, where that is possible, the place in it. */
export async function goToText(
  sessionId: string,
  { match }: FoundText,
): Promise<void> {
  await showSession(sessionId);
  if (match) {
    getDefaultTerminalRuntimeRegistryIfInitialized()
      ?.get(sessionId)
      ?.reveal(match);
  }
}
