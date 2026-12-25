import { create } from "zustand";
import {
  observeProgram,
  signalCall,
} from "@/features/notifications/attention";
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
  type ClaudeNow,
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

/** How long a Claude that was stopped may take to save its work. */
export const SAVING_MS = 5000;
const SAVING_LOOK_MS = 250;

/** The terminal can take the session later, or once the user says so. */
const NOT_READY: readonly ClaudeResume[] = [
  "busy",
  "unfinished",
  "used",
  "noAnswer",
];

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

/** Where a session was asked for and Claude has not shown yet that it has it. */
const unconfirmed = new Set<string>();
/** When to stop waiting for it to show. */
const timeouts = new Map<string, ReturnType<typeof setTimeout>>();

const liveSessionOf = (sessionId: string) =>
  findLiveSession(
    getDefaultTerminalRuntimeRegistryIfInitialized()?.get(sessionId),
  );

type ResumeOptions = {
  /** The shell has just started, and anything typed there calls it off. */
  unasked?: boolean;
  /** The user goes on with a terminal that they had stopped. */
  afterStop?: boolean;
  /** Has to succeed first. */
  after?: Promise<unknown>;
};

/** Goes on with the Claude session that ran in a terminal, at its prompt. */
export async function resumeClaude(
  sessionId: string,
  { unasked = false, afterStop = false, after }: ResumeOptions = {},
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
  const startOver =
    !unasked && useClaudeResume.getState().tries[sessionId] === "used";
  const launch = live.launches();
  // The terminal can be closed or get another shell at any time.
  const sameShell = () =>
    liveSessionOf(sessionId) === live && live.launches() === launch;
  setTry(sessionId, "started");
  try {
    await after;
    if (!sameShell()) return;
    // Claude can come and go before the answer does.
    unconfirmed.add(sessionId);
    const resume = () => api.resume(sessionId, claude, unasked, startOver);
    let result = await resume();
    if (afterStop) {
      // The Claude that was stopped here can still be saving.
      const until = Date.now() + SAVING_MS;
      while (result === "running" && sameShell() && Date.now() < until) {
        await new Promise((resolve) => setTimeout(resolve, SAVING_LOOK_MS));
        if (sameShell()) result = await resume();
      }
    }
    if (!sameShell()) return;
    // Only who asked for it wants to know why not.
    const isSilent = unasked && !afterStop && NOT_READY.includes(result);
    const isOver = result === "started" && !unconfirmed.has(sessionId);
    setTry(sessionId, isSilent || isOver ? null : result);
    if (result !== "started") unconfirmed.delete(sessionId);
    if (result !== "started" || isOver) return;
    // One of an earlier try would cut this one short.
    clearTimeout(timeouts.get(sessionId));
    const timeout = setTimeout(() => {
      timeouts.delete(sessionId);
      if (
        sameShell() &&
        useClaudeResume.getState().tries[sessionId] === "started"
      ) {
        setTry(sessionId, null);
      }
    }, START_TIMEOUT_MS);
    timeouts.set(sessionId, timeout);
  } catch (error) {
    if (!sameShell()) return;
    forgetResume(sessionId);
    throw error;
  }
}

/** The terminal was closed or has a new shell. */
export function forgetResume(sessionId: string): void {
  unconfirmed.delete(sessionId);
  setTry(sessionId, null);
}

/** Back at the prompt: the user is done with it, if it has come up at all. */
export function claudeEnded(sessionId: string): void {
  // An answer on its way is about this one, not about the next.
  latestLook.delete(sessionId);
  misses.delete(sessionId);
  if (unconfirmed.has(sessionId)) forgetResume(sessionId);
  else dismissResume(sessionId);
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
/** How long the usual look waits for the one before. */
export const SLOW_LOOK_MS = 30_000;
let looks = 0;
/** The look whose answer counts, while there is none yet. */
const latestLook = new Map<string, { look: number; since: number }>();
/** Looks in a row that found nothing, though a Claude runs there. */
const misses = new Map<string, number>();
const MAX_MISSES = 2;
/** When each conversation last called the user, as far as they were told. */
const lastCalls = new Map<string, number>();
/** A Claude that was started just now can have called before the first look. */
const FIRST_LOOK_MS = 15_000;
/** Last looks on their way; another one would take their place. */
let lastLooks = 0;

export const runsClaude = (session: TerminalSessionView | undefined) =>
  session?.foregroundProcessTitle === CLAUDE;

/**
 * The session that a terminal has open now, or had open last. Null when Claude
 * runs there and nobody can tell with which one.
 */
export async function currentClaude(
  sessionId: string,
): Promise<string | null | undefined> {
  if (runsClaude(useTerminalStore.getState().sessions[sessionId])) {
    return (await api.sessionOf(sessionId).catch(() => null))?.id ?? null;
  }
  return useSessionMemory.getState().entries[sessionId]?.claude;
}

/** Without those that the user was told, or from before anybody looked. */
function newCalls({ id, calls }: ClaudeNow): ClaudeNow["calls"] {
  const last = lastCalls.get(id) ?? Date.now() - FIRST_LOOK_MS;
  const unseen = calls.filter(({ at }) => at > last);
  lastCalls.set(id, unseen.at(-1)?.at ?? last);
  return unseen;
}

/** `isUnseen` is for a terminal that was not on screen since the page began. */
async function track(sessionId: string, isUnseen = false): Promise<void> {
  looks += 1;
  const look = looks;
  latestLook.set(sessionId, { look, since: Date.now() });
  const live = liveSessionOf(sessionId);
  const shell = live?.shell();
  // Without an answer the terminal was closed; its memory goes with it.
  const claude = await api.sessionOf(sessionId).catch(() => null);
  if (latestLook.get(sessionId)?.look !== look) return;
  latestLook.delete(sessionId);
  // It was about the shell that was there before. One that is not on screen
  // stays the same when the user opens its workspace now.
  if (
    !isUnseen &&
    (liveSessionOf(sessionId) !== live || live?.shell() !== shell)
  ) {
    misses.delete(sessionId);
    return;
  }
  const session = useTerminalStore.getState().sessions[sessionId];
  // Claude may have ended while the answer was on its way, or is about to.
  const isThere = isUnseen
    ? claude
    : runsClaude(session) && session?.status !== "closing";
  if (!isThere) {
    misses.delete(sessionId);
    return;
  }
  if (!claude) {
    const count = (misses.get(sessionId) ?? 0) + 1;
    misses.set(sessionId, count);
    // What it did before says nothing about now.
    if (count >= MAX_MISSES) observeProgram(sessionId, null);
    return;
  }
  misses.delete(sessionId);
  unconfirmed.delete(sessionId);
  const memory = useSessionMemory.getState();
  const known = memory.entries[sessionId];
  const isSame = known?.claude === claude.id;
  // Nothing ended there when the user goes on with another conversation.
  if (!isSame) observeProgram(sessionId, null);
  observeProgram(sessionId, claude.state, claude.since);
  for (const call of newCalls(claude)) signalCall(sessionId, call);
  const title = agentTopic(CLAUDE, session?.oscTitle ?? null) ?? undefined;
  memory.remember(sessionId, {
    claude: claude.id,
    claudeTitle: isUnseen && isSame ? known.claudeTitle : title,
  });
}

/** Learns which session each running Claude has open. */
export async function trackClaude(): Promise<void> {
  // Without waiting, no answer would ever count where they take long.
  const isWaiting = (id: string) =>
    Date.now() - (latestLook.get(id)?.since ?? -Infinity) < SLOW_LOOK_MS;
  if (lastLooks === 0) await lookAt((id) => !isWaiting(id));
}

async function lookAt(isMeant: (id: string) => boolean): Promise<void> {
  await Promise.all(
    Object.entries(useTerminalStore.getState().sessions)
      .filter(([id, session]) => runsClaude(session) && isMeant(id))
      .map(([id]) => track(id)),
  );
}

/** Waits for a look that is the last one before `then`, but not for long. */
async function lookLast(
  look: () => Promise<void>,
  then?: () => Promise<void>,
): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  lastLooks += 1;
  try {
    await Promise.race([
      look(),
      new Promise((resolve) => {
        timer = setTimeout(resolve, LAST_LOOK_MS);
      }),
    ]);
    clearTimeout(timer);
    await then?.();
  } finally {
    lastLooks -= 1;
  }
}

/** Keeps what is known about the terminals, just before the app ends them. */
export function freezeSessions(): Promise<void> {
  const lookAtAll = () => lookAt(() => true);
  return lookLast(lookAtAll, () => useSessionMemory.getState().freeze());
}

/** The same for one terminal that the user stops. */
export async function lookOnceMore(sessionId: string): Promise<void> {
  const session = useTerminalStore.getState().sessions[sessionId];
  if (session && !runsClaude(session)) return;
  await lookLast(() => track(sessionId, !session));
  // What comes later is about a terminal that has ended by then.
  latestLook.delete(sessionId);
}

export function resetClaudeResumeForTests(): void {
  api = tauriClaudeApi;
  latestLook.clear();
  misses.clear();
  lastCalls.clear();
  unconfirmed.clear();
  timeouts.forEach((timeout) => clearTimeout(timeout));
  timeouts.clear();
  lastLooks = 0;
  useClaudeResume.setState({ tries: {} });
}
