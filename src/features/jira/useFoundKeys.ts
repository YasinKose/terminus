import { useEffect, useMemo, useState } from "react";
import { currentClaude, getClaudeApi } from "@/features/claude/resume";
import { findTerminal } from "@/features/notifications/findTerminal";
import { useSessionMemory } from "@/features/sessions/sessionMemory";
import { currentSessionTitle } from "@/features/sessions/sessionTitle";
import { useSettingsStore } from "@/features/settings/settingsStore";
import { getDefaultTerminalRuntimeRegistryIfInitialized } from "@/features/terminal/runtime";
import { useTerminalStore } from "@/features/terminal/terminalStore";
import { useWorkspaceStore } from "@/features/workspaces/workspaceStore";
import { keyFinder, NO_KEYS, type FoundKeys } from "./issueKeys";

/*
 * All of this stays on the computer, and Jira is asked nothing. Every terminal
 * on screen looks for keys, so nothing here runs while its output goes on.
 */

type Said = FoundKeys["said"];

const NO_CODES: readonly string[] = [];

type Reading = { codes: readonly string[]; since: number; said: Promise<Said> };

/** What each conversation said when it was read last, or is about to say. */
const conversations = new Map<string, Reading>();
/** It is read from its beginning each time, and can be hundreds of MB long. */
const KEPT_MS = 60_000;

/** Rejects when there is no answer; the next one who asks tries again. */
function readConversation(
  claude: string,
  codes: readonly string[],
  keptMs = KEPT_MS,
): Promise<Said> {
  const known = conversations.get(claude);
  const now = performance.now();
  if (known?.codes === codes && now - known.since < keptMs) return known.said;
  const said = getClaudeApi().countKeys(claude, [...codes]);
  const reading = { codes, since: now, said };
  conversations.set(claude, reading);
  said.catch(() => {
    if (conversations.get(claude) === reading) conversations.delete(claude);
  });
  return said;
}

const readOutput = (sessionId: string, codes: readonly string[]) =>
  getDefaultTerminalRuntimeRegistryIfInitialized()
    ?.get(sessionId)
    ?.collectKeys(codes) ?? NO_KEYS.shown;

const isUnread = (error: unknown) =>
  console.warn("could not look for issues in the conversation", error);

/**
 * Where issues of the user's projects come up in a terminal: in its name at once,
 * in the output and in the conversation whenever no more output comes. While it is
 * not wanted, that stays as it was.
 */
export function useFoundKeys(
  sessionId: string,
  title: string,
  isWanted: boolean,
): FoundKeys {
  const codes = useSettingsStore((s) => s.jiraProjects?.codes ?? NO_CODES);
  const claude = useSessionMemory((s) => s.entries[sessionId]?.claude);
  const claudeTitle = useSessionMemory((s) => s.entries[sessionId]?.claudeTitle);
  const isQuiet = useTerminalStore(
    (s) => s.sessions[sessionId]?.activity !== "active",
  );
  const [shown, setShown] = useState(NO_KEYS.shown);
  const [told, setTold] = useState<{ claude: string; said: Said } | null>(null);
  const isLooking = isWanted && codes.length > 0;

  useEffect(() => {
    if (isLooking && isQuiet) setShown(readOutput(sessionId, codes));
  }, [codes, isLooking, isQuiet, sessionId]);

  useEffect(() => {
    if (!isLooking || !isQuiet || !claude) return;
    let isCurrent = true;
    readConversation(claude, codes)
      .then((said) => {
        if (isCurrent) setTold({ claude, said });
      })
      .catch(isUnread);
    return () => {
      isCurrent = false;
    };
  }, [claude, codes, isLooking, isQuiet]);

  const find = useMemo(() => keyFinder(codes), [codes]);
  const said = claude && told?.claude === claude ? told.said : NO_KEYS.said;
  return useMemo(
    () => ({ named: [title, claudeTitle ?? ""].flatMap(find), said, shown }),
    [claudeTitle, find, said, shown, title],
  );
}

/** All of them as they are now, for somebody who looks at them. */
export async function readFoundKeys(sessionId: string): Promise<FoundKeys> {
  const codes = useSettingsStore.getState().jiraProjects?.codes ?? NO_CODES;
  if (codes.length === 0) return NO_KEYS;
  const { workspaces } = useWorkspaceStore.getState();
  const leaf = findTerminal(workspaces, sessionId)?.leaf;
  const names = [
    leaf ? currentSessionTitle(leaf) : "",
    useSessionMemory.getState().entries[sessionId]?.claudeTitle ?? "",
  ];
  const shown = readOutput(sessionId, codes);
  let said = NO_KEYS.said;
  try {
    const claude = await currentClaude(sessionId);
    if (claude) said = await readConversation(claude, codes, 0);
  } catch (error) {
    isUnread(error);
  }
  return { named: names.flatMap(keyFinder(codes)), said, shown };
}

export function resetFoundKeysForTests(): void {
  conversations.clear();
}
