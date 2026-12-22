import { create } from "zustand";
import {
  isClaudeSessionId,
  useSessionMemory,
} from "@/features/sessions/sessionMemory";
import { findLiveSession } from "@/features/terminal/liveSession";
import { getDefaultTerminalRuntimeRegistryIfInitialized } from "@/features/terminal/runtime";
import {
  tauriClaudeApi,
  type ClaudeApi,
  type ClaudeResume,
} from "@/lib/tauri/claude";

/** How long Claude may take to appear before the offer comes back. */
export const START_TIMEOUT_MS = 10_000;

let api: ClaudeApi = tauriClaudeApi;

export function setClaudeApi(next: ClaudeApi): void {
  api = next;
}

export function getClaudeApi(): ClaudeApi {
  return api;
}

type ResumeState = {
  /** The last try in a terminal; "started" until Claude shows up. */
  tries: Record<string, ClaudeResume>;
};

export const useClaudeResume = create<ResumeState>(() => ({ tries: {} }));

function setTry(sessionId: string, value: ClaudeResume | null): void {
  useClaudeResume.setState((s) => {
    const { [sessionId]: _previous, ...tries } = s.tries;
    return { tries: value ? { ...tries, [sessionId]: value } : tries };
  });
}

/** Goes on with the Claude session that ran in a terminal, at its prompt. */
export async function resumeClaude(sessionId: string): Promise<void> {
  const claude = useSessionMemory.getState().entries[sessionId]?.claude;
  const live = findLiveSession(
    getDefaultTerminalRuntimeRegistryIfInitialized()?.get(sessionId),
  );
  if (!live || !isClaudeSessionId(claude)) return;
  if (useClaudeResume.getState().tries[sessionId] === "started") return;
  setTry(sessionId, "started");
  try {
    // A shell that is still starting could take the command as an answer.
    const result = (await live.whenQuiet())
      ? await api.resume(sessionId, claude)
      : "busy";
    setTry(sessionId, result);
    if (result !== "started") return;
    setTimeout(() => {
      if (useClaudeResume.getState().tries[sessionId] === "started") {
        setTry(sessionId, null);
      }
    }, START_TIMEOUT_MS);
  } catch (error) {
    setTry(sessionId, null);
    throw error;
  }
}

/** The user does not want to go on with it. */
export function dismissResume(sessionId: string): void {
  setTry(sessionId, null);
  useSessionMemory.getState().remember(sessionId, {
    claude: undefined,
    claudeTitle: undefined,
    autoResume: undefined,
  });
}

export function resetClaudeResumeForTests(): void {
  api = tauriClaudeApi;
  useClaudeResume.setState({ tries: {} });
}
