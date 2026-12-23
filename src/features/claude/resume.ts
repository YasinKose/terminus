import { create } from "zustand";
import { observeProgram } from "@/features/notifications/attention";
import {
  isClaudeSessionId,
  useSessionMemory,
} from "@/features/sessions/sessionMemory";
import { agentTopic } from "@/features/terminal/agentTitle";
import { findLiveSession } from "@/features/terminal/liveSession";
import { getDefaultTerminalRuntimeRegistryIfInitialized } from "@/features/terminal/runtime";
import {
  useTerminalStore,
  type TerminalSessionView,
} from "@/features/terminal/terminalStore";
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
    if (!value && !(sessionId in s.tries)) return s;
    const { [sessionId]: _previous, ...tries } = s.tries;
    return { tries: value ? { ...tries, [sessionId]: value } : tries };
  });
}

const liveSessionOf = (sessionId: string) =>
  findLiveSession(
    getDefaultTerminalRuntimeRegistryIfInitialized()?.get(sessionId),
  );

type ResumeOptions = {
  /** The user did not press anything for it. */
  unasked?: boolean;
  /** Has to succeed first. */
  after?: Promise<unknown>;
};

/** Goes on with the Claude session that ran in a terminal, at its prompt. */
export async function resumeClaude(
  sessionId: string,
  { unasked = false, after }: ResumeOptions = {},
): Promise<void> {
  const claude = useSessionMemory.getState().entries[sessionId]?.claude;
  const live = liveSessionOf(sessionId);
  const wanted =
    live !== null &&
    isClaudeSessionId(claude) &&
    useClaudeResume.getState().tries[sessionId] !== "started";
  if (!wanted) {
    await after;
    return;
  }
  const launch = live.launches();
  // The terminal can be closed or get another shell at any time.
  const sameShell = () =>
    liveSessionOf(sessionId) === live && live.launches() === launch;
  setTry(sessionId, "started");
  try {
    await after;
    if (!sameShell()) return;
    const result = await api.resume(sessionId, claude, unasked);
    if (!sameShell()) return;
    const notReady = result === "busy" || result === "unfinished";
    setTry(sessionId, unasked && notReady ? null : result);
    if (result !== "started") return;
    setTimeout(() => {
      if (
        sameShell() &&
        useClaudeResume.getState().tries[sessionId] === "started"
      ) {
        setTry(sessionId, null);
      }
    }, START_TIMEOUT_MS);
  } catch (error) {
    if (!sameShell()) return;
    setTry(sessionId, null);
    throw error;
  }
}

/** The terminal was closed or has a new shell. */
export function forgetResume(sessionId: string): void {
  setTry(sessionId, null);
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

const CLAUDE = "Claude Code";
/** Quitting does not wait longer for the last answers. */
export const LAST_LOOK_MS = 1000;
let looks = 0;
const latestLook = new Map<string, number>();
/** Looks in a row that found nothing, though a Claude runs there. */
const misses = new Map<string, number>();
const MAX_MISSES = 2;
/** The last look is on its way; another one would take its place. */
let lastLook = false;

export const runsClaude = (session: TerminalSessionView | undefined) =>
  session?.foregroundProcessTitle === CLAUDE;

async function track(sessionId: string): Promise<void> {
  looks += 1;
  const look = looks;
  latestLook.set(sessionId, look);
  // Without an answer the terminal was closed; its memory goes with it.
  const claude = await api.sessionOf(sessionId).catch(() => null);
  if (latestLook.get(sessionId) !== look) return;
  latestLook.delete(sessionId);
  const session = useTerminalStore.getState().sessions[sessionId];
  // Claude may have ended while the answer was on its way.
  if (!runsClaude(session)) return void misses.delete(sessionId);
  if (!claude) {
    const count = (misses.get(sessionId) ?? 0) + 1;
    misses.set(sessionId, count);
    // What it did before says nothing about now.
    if (count >= MAX_MISSES) observeProgram(sessionId, null);
    return;
  }
  misses.delete(sessionId);
  const memory = useSessionMemory.getState();
  // Nothing ended there when the user goes on with another conversation.
  if (memory.entries[sessionId]?.claude !== claude.id) {
    observeProgram(sessionId, null);
  }
  observeProgram(sessionId, claude.state, claude.since);
  memory.remember(sessionId, {
    claude: claude.id,
    claudeTitle: agentTopic(CLAUDE, session?.oscTitle ?? null) ?? undefined,
  });
}

/** Learns which session each running Claude has open. */
export async function trackClaude(): Promise<void> {
  if (!lastLook) await lookAtAll();
}

async function lookAtAll(): Promise<void> {
  await Promise.all(
    Object.entries(useTerminalStore.getState().sessions)
      .filter(([, session]) => runsClaude(session))
      .map(([id]) => track(id)),
  );
}

/** Keeps what is known about the terminals, just before the app ends them. */
export async function freezeSessions(): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  lastLook = true;
  try {
    await Promise.race([
      lookAtAll(),
      new Promise((resolve) => {
        timer = setTimeout(resolve, LAST_LOOK_MS);
      }),
    ]);
    clearTimeout(timer);
    await useSessionMemory.getState().freeze();
  } finally {
    lastLook = false;
  }
}

export function resetClaudeResumeForTests(): void {
  api = tauriClaudeApi;
  latestLook.clear();
  misses.clear();
  useClaudeResume.setState({ tries: {} });
}
