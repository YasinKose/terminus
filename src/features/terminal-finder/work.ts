import { useEffect, useState } from "react";
import { nextNumber } from "@/features/claude/question";
import { getClaudeApi } from "@/features/claude/resume";
import {
  listTerminals,
  type KnownTerminal,
} from "@/features/sessions/everyTerminal";
import { useSessionMemory } from "@/features/sessions/sessionMemory";
import { getDefaultTerminalRuntimeRegistryIfInitialized } from "@/features/terminal/runtime";
import { useTerminalStore } from "@/features/terminal/terminalStore";
import type { ClaudeMentions, ClaudeQuote } from "@/lib/tauri/claude";
import { foldCase } from "@/lib/utils/foldCase";

/** While the user is still writing the number. */
export const LOOK_UP_MS = 200;

/** Why a terminal has to do with the work, the surest first. */
const EVIDENCE = ["named", "discussed", "printed"] as const;
export type Evidence = (typeof EVIDENCE)[number];

export type WorkPlace = {
  sessionId: string;
  evidence: Evidence;
  /** The newest thing that was said about it. */
  said: ClaudeQuote | null;
};

const WORK_NAME =
  /(?<![\p{L}\p{N}])\p{L}[\p{L}\p{N}]{1,9}-[0-9]{1,7}(?![\p{L}\p{N}])/gu;
/** Written the same way, but nobody's work. */
const NO_WORK = /^(utf|gpt|claude|opus|sonnet|haiku|fable|sha|iso|x86|covid)-/i;

/** The name of the work that a request is about, such as "ABC-123". */
export function workIn(request: string): string | null {
  const found = request.normalize("NFC").match(WORK_NAME) ?? [];
  return found.find((name) => !NO_WORK.test(name)) ?? null;
}

/** ABC-1234 is other work than ABC-123. */
export function names(text: string, work: string): boolean {
  const folded = foldCase(text.normalize("NFC"));
  const wanted = foldCase(work);
  for (
    let at = folded.indexOf(wanted);
    at >= 0;
    at = folded.indexOf(wanted, at + 1)
  ) {
    const before = folded.slice(0, at);
    const after = folded.slice(at + wanted.length);
    if (!/[\p{L}\p{N}]$/u.test(before) && !/^[0-9]/.test(after)) return true;
  }
  return false;
}

function isNamedAfter(terminal: KnownTerminal, work: string): boolean {
  const { sessionId, title, leaf, workspace } = terminal;
  const session = useTerminalStore.getState().sessions[sessionId];
  const memory = useSessionMemory.getState().entries[sessionId];
  return [
    title,
    session?.oscTitle,
    memory?.claudeTitle,
    workspace.name,
    // A worktree often has the name of its branch.
    session?.cwd ?? memory?.cwd ?? leaf.initialCwd,
  ].some((text) => text && names(text, work));
}

function isPrinted(sessionId: string, work: string): boolean {
  const found = getDefaultTerminalRuntimeRegistryIfInitialized()
    ?.get(sessionId)
    // Many lines can have only a longer number.
    ?.findText(work, Infinity);
  return Boolean(found?.matches.some(({ line }) => names(line, work)));
}

/** The newest thing about it, or what can be the answer to that. */
function newest({ asked, told, last }: ClaudeMentions): ClaudeQuote | null {
  const askedAt = asked?.at ?? 0;
  const isAnswer = (quote: ClaudeQuote | null) => (quote?.at ?? 0) >= askedAt;
  if (told && isAnswer(told)) return told;
  // It would be the one above if it named this work.
  if (last && isAnswer(last) && !workIn(last.text)) return last;
  return asked;
}

async function mentionsOf(
  claudes: string[],
  work: string,
): Promise<Record<string, ClaudeMentions>> {
  if (claudes.length === 0) return {};
  try {
    return await getClaudeApi().findMentions(nextNumber(), claudes, work);
  } catch (error) {
    // Names and output can still tell.
    console.warn("could not read the conversations", error);
    return {};
  }
}

/**
 * Where the work is done or was discussed. Asks nobody outside. Gives up once
 * `goesOn` says so.
 */
export async function findWork(
  work: string,
  goesOn: () => boolean,
): Promise<WorkPlace[]> {
  const terminals = listTerminals();
  const claudes = terminals.flatMap(({ claude }) => (claude ? [claude] : []));
  const mentions = await mentionsOf(claudes, work);
  const places: (WorkPlace & { at: number; isAsked: boolean })[] = [];
  for (const terminal of terminals) {
    if (!goesOn()) return [];
    const { sessionId, claude } = terminal;
    const found = claude ? mentions[claude] : undefined;
    let evidence: Evidence | null = found ? "discussed" : null;
    if (isNamedAfter(terminal, work)) evidence = "named";
    if (!evidence) {
      if (isPrinted(sessionId, work)) evidence = "printed";
      // Typing and output go on between two terminals.
      await new Promise((resolve) => setTimeout(resolve));
    }
    if (!evidence) continue;
    places.push({
      sessionId,
      evidence,
      said: found ? newest(found) : null,
      at: Math.max(found?.told?.at ?? 0, found?.asked?.at ?? 0),
      // Claude also names work that it only read about.
      isAsked: Boolean(found?.asked),
    });
  }
  return places
    .sort(
      (a, b) =>
        EVIDENCE.indexOf(a.evidence) - EVIDENCE.indexOf(b.evidence) ||
        Number(b.isAsked) - Number(a.isAsked) ||
        b.at - a.at,
    )
    .map(({ sessionId, evidence, said }) => ({ sessionId, evidence, said }));
}

/** Follows what is written; `places` is null until they are known. */
export function useWork(request: string): {
  work: string | null;
  places: WorkPlace[] | null;
} {
  const work = workIn(request);
  const [found, setFound] = useState<{ work: string; places: WorkPlace[] }>();

  useEffect(() => {
    if (!work) return;
    let current = true;
    let looking = false;
    const look = async () => {
      looking = true;
      const places = await findWork(work, () => current);
      looking = false;
      if (current) setFound({ work, places });
    };
    const timer = setTimeout(() => {
      // Claude can still be asked.
      look().catch((error) =>
        console.warn("could not look for the work", error),
      );
    }, LOOK_UP_MS);
    return () => {
      current = false;
      clearTimeout(timer);
      if (!looking) return;
      // A newer search ends the one that still reads the conversations.
      getClaudeApi()
        .findText(nextNumber(), [], "")
        .catch(() => undefined);
    };
  }, [work]);

  return { work, places: found?.work === work ? found!.places : null };
}
