import { create } from "zustand";
import { useOverlays } from "@/components/ui/overlay-mark";
import i18n from "@/i18n";
import {
  tauriNotificationsApi,
  type NotificationsApi,
  type TerminalNotification,
} from "@/lib/tauri/notifications";
import { reportError } from "@/lib/errors";
import { hidesTerminals } from "@/features/editor/editorStore";
import { useProjectStore } from "@/features/projects/projectStore";
import { useSettingsStore } from "@/features/settings/settingsStore";
import { useTerminalStore } from "@/features/terminal/terminalStore";
import { currentSessionTitle } from "@/features/sessions/sessionTitle";
import { useUiStore } from "@/features/ui/uiStore";
import { useWorkspaceStore } from "@/features/workspaces/workspaceStore";
import { findTerminal } from "./findTerminal";
import {
  createProgramStatus,
  type AttentionReason,
  type AttentionSignal,
  type ObservedState,
  type ProgramActivity,
  type ProgramStatus,
  type ProgramStatusEvent,
  type Wait,
} from "./programStatus";

export type Snooze = Wait & { until: number };

/**
 * Which terminals wait for the user. Kept outside the terminal components, so
 * it survives switching to another project, which unmounts them.
 */
type AttentionStoreState = {
  waiting: Record<string, AttentionReason>;
  /** Since when they wait, in milliseconds since 1970. */
  since: Record<string, number>;
  /**
   * Put off by the user. They do not count as waiting until the time is over
   * or something new happens there.
   */
  snoozed: Record<string, Snooze>;
  /** What the program in a terminal reports to be doing. */
  programs: Record<string, ProgramActivity>;
  /** Whether Terminus is the app the user works in. */
  windowActive: boolean;
};

export const useAttentionStore = create<AttentionStoreState>(() => ({
  waiting: {},
  since: {},
  snoozed: {},
  programs: {},
  windowActive: true,
}));

export const SNOOZE_MS = 30 * 60 * 1000;
const LOOK_AT_CLOCK_MS = 30 * 1000;
const snoozeTimers = new Map<string, ReturnType<typeof setInterval>>();

/** Passing through a window on the way to another app is not looking at it. */
export const SEEN_AFTER_MS = 1000;
/** From when to when the user last looked at each terminal for a while. */
const lastVisits = new Map<string, { from: number; to: number }>();

let api: NotificationsApi = tauriNotificationsApi;
const programs = new Map<string, ProgramStatus>();

/** A program can write reports far faster than anyone reads notifications. */
const REPEAT_AFTER_MS = 3000;
const lastSent = new Map<string, number>();
/** When a program in each terminal last called the user there. */
const lastNotices = new Map<string, number>();
/** Claude notes a call in its record at the same moment. */
const SAME_CALL_MS = 2000;

export function setNotificationsApi(next: NotificationsApi): void {
  api = next;
}

/**
 * The pane the user can be looking at: a selected pane alone is not enough,
 * because another app may be in front or something may cover it.
 */
export function getWatchedPane(): string | null {
  const { open, isNavigating } = useOverlays.getState();
  return open > 0 || isNavigating ? null : getPaneInFront();
}

/** The same, but a dialog or menu may be open over it. */
export function getPaneInFront(): string | null {
  if (!useAttentionStore.getState().windowActive) return null;
  if (useSettingsStore.getState().settingsOpen) return null;
  // Not `terminalCover()`: while another terminal is looked at, that is null,
  // and the selected one behind it would count as seen.
  if (useUiStore.getState().jira || hidesTerminals()) return null;
  const { activeWorkspaceId, workspaces } = useWorkspaceStore.getState();
  const workspace = workspaces.find(({ id }) => id === activeWorkspaceId);
  if (!workspace?.activePaneId) return null;
  const maximised = useUiStore.getState().focusedPanes[workspace.id];
  if (maximised && maximised !== workspace.activePaneId) return null;
  return workspace.activePaneId;
}

function without<T>(entries: Record<string, T>, id: string): Record<string, T> {
  const { [id]: _gone, ...others } = entries;
  return others;
}

function clearWaiting(sessionId: string): void {
  useAttentionStore.setState((state) =>
    sessionId in state.waiting
      ? {
          waiting: without(state.waiting, sessionId),
          since: without(state.since, sessionId),
        }
      : state,
  );
}

function endSnooze(sessionId: string): Snooze | null {
  clearInterval(snoozeTimers.get(sessionId));
  snoozeTimers.delete(sessionId);
  const snooze = useAttentionStore.getState().snoozed[sessionId] ?? null;
  if (snooze) {
    useAttentionStore.setState(({ snoozed }) => ({
      snoozed: without(snoozed, sessionId),
    }));
  }
  return snooze;
}

/** Puts it off for a while; nothing is said to the program in it. */
export function snoozeTerminal(sessionId: string): void {
  const { waiting, since } = useAttentionStore.getState();
  const reason = waiting[sessionId];
  if (!reason) return;
  const now = Date.now();
  const snooze = {
    reason,
    since: since[sessionId] ?? now,
    until: now + SNOOZE_MS,
  };
  clearWaiting(sessionId);
  useAttentionStore.setState(({ snoozed }) => ({
    snoozed: { ...snoozed, [sessionId]: snooze },
  }));
  snoozeTimers.set(
    sessionId,
    // One long timer would stand still while the computer sleeps.
    setInterval(() => {
      if (Date.now() < snooze.until) return;
      wakeTerminal(sessionId);
      notify(sessionId, reason, getWatchedPane() === sessionId);
    }, LOOK_AT_CLOCK_MS),
  );
}

/** It waits again, for as long as it really has. */
export function wakeTerminal(sessionId: string): void {
  const snooze = endSnooze(sessionId);
  if (!snooze) return;
  const { reason } = snooze;
  // Of several questions another one can be open by now.
  const wait = programs.get(sessionId)?.wait();
  const since = wait?.reason === reason ? wait.since : snooze.since;
  markWaiting(sessionId, reason, since);
}

/** A question stays open until it is answered, even after it was seen. */
function isBlocked(sessionId: string): boolean {
  return programs.get(sessionId)?.activity()?.state === "blocked";
}

export function markPaneSeen(sessionId: string): void {
  const program = programs.get(sessionId);
  if (program) {
    program.markSeen();
    setActivity(sessionId, program.activity());
  }
  if (isBlocked(sessionId)) return;
  clearWaiting(sessionId);
  endSnooze(sessionId);
}

function setActivity(
  sessionId: string,
  activity: ProgramActivity | null,
): void {
  useAttentionStore.setState((state) => {
    const current = state.programs[sessionId];
    if (
      current?.state === activity?.state &&
      current?.message === activity?.message &&
      current?.since === activity?.since
    ) {
      return state;
    }
    const others = without(state.programs, sessionId);
    return {
      programs: activity ? { ...others, [sessionId]: activity } : others,
    };
  });
}

/** Output of a terminal can still be parsed after it was closed. */
function isOpen(sessionId: string): boolean {
  return (
    findTerminal(useWorkspaceStore.getState().workspaces, sessionId) !== null
  );
}

function markWaiting(
  sessionId: string,
  reason: AttentionReason,
  since?: number,
): void {
  useAttentionStore.setState((state) => {
    const current = state.waiting[sessionId];
    if (current && reason === "notice") return state;
    const began = since ?? Date.now();
    if (current === reason && state.since[sessionId] === began) return state;
    return {
      waiting: { ...state.waiting, [sessionId]: reason },
      since: { ...state.since, [sessionId]: began },
    };
  });
}

function wantsNotification(reason: AttentionReason, watched: boolean): boolean {
  const { notificationMode, notifyBlocked, notifyFinished } =
    useSettingsStore.getState();
  if (notificationMode === "off") return false;
  if (notificationMode === "unfocused" && watched) return false;
  if (reason === "blocked") return notifyBlocked;
  if (reason === "finished" || reason === "failed") return notifyFinished;
  return true;
}

function describeTerminal(sessionId: string): string {
  const found = findTerminal(
    useWorkspaceStore.getState().workspaces,
    sessionId,
  );
  const project = useProjectStore
    .getState()
    .projects.find(({ id }) => id === found?.workspace.projectId);
  const title = found
    ? currentSessionTitle(found.leaf)
    : i18n.t("terminal.defaultTitle");
  return [project?.displayName, found?.workspace.name, title]
    .filter(Boolean)
    .join(" · ");
}

function notify(
  sessionId: string,
  reason: AttentionReason,
  watched: boolean,
): void {
  if (!wantsNotification(reason, watched)) return;
  const key = `${reason}:${sessionId}`;
  const now = Date.now();
  if (now - (lastSent.get(key) ?? -Infinity) < REPEAT_AFTER_MS) return;
  if (!isOpen(sessionId)) return;
  lastSent.set(key, now);
  send({
    sessionId,
    reason,
    title: i18n.t(`notifications.reasons.${reason}`),
    body: describeTerminal(sessionId),
  });
}

function send(notification: TerminalNotification): void {
  api
    .notify(notification)
    .catch((error) => reportError(i18n.t("errors.notify"), error));
}

/** A program explicitly asked for the user. */
export function signalAttention(
  sessionId: string,
  reason: AttentionReason,
): void {
  if (reason === "notice") lastNotices.set(sessionId, Date.now());
  const putOff = useAttentionStore.getState().snoozed[sessionId]?.reason;
  if (putOff && putOff !== "notice") {
    // Agents repeat like this what they have reported already.
    const session = useTerminalStore.getState().sessions[sessionId];
    if (putOff === "blocked" || session?.foregroundProcessTitle) return;
  }
  endSnooze(sessionId);
  const watched = getWatchedPane() === sessionId;
  if (!watched) markWaiting(sessionId, reason);
  notify(sessionId, reason, watched);
}

/**
 * Claude called the user, who was not at its terminal. It writes that only to
 * terminals that it knows, unless its settings say otherwise.
 */
export function signalCall(
  sessionId: string,
  { text, at }: { text: string; at: number },
): void {
  if (!isOpen(sessionId)) return;
  const written = lastNotices.get(sessionId) ?? -Infinity;
  if (Math.abs(at - written) < SAME_CALL_MS) return;
  const { snoozed } = useAttentionStore.getState();
  if (snoozed[sessionId]?.reason === "notice") endSnooze(sessionId);
  const watched = getWatchedPane() === sessionId;
  // A question that was put off stays so; this has nothing to do with it.
  const isPutOff = sessionId in useAttentionStore.getState().snoozed;
  if (!watched && !isPutOff) markWaiting(sessionId, "notice");
  if (!wantsNotification("notice", watched)) return;
  const title = describeTerminal(sessionId);
  send({ sessionId, reason: "message", title, body: text });
}

/** Shells also ring the bell for failed completions, so it only marks the pane. */
export function signalBell(sessionId: string): void {
  if (getWatchedPane() === sessionId) return;
  // Agents ring it along with a question that the user has put off.
  if (sessionId in useAttentionStore.getState().snoozed) return;
  markWaiting(sessionId, "notice");
}

/** What is known of a terminal's program; begins with the first news of it. */
function programOf(sessionId: string): ProgramStatus | null {
  const known = programs.get(sessionId);
  if (known || !isOpen(sessionId)) return known ?? null;
  const program = createProgramStatus();
  programs.set(sessionId, program);
  return program;
}

function apply(
  sessionId: string,
  program: ProgramStatus,
  signal: AttentionSignal | null,
): void {
  const watched = getWatchedPane() === sessionId;
  if (signal && watched) program.markSeen();
  setActivity(sessionId, program.activity());
  const wait = program.wait();
  const putOff = useAttentionStore.getState().snoozed[sessionId]?.reason;
  // The same question again does not end that it was put off, but the answer
  // does. A call has nothing to do with what the program reports.
  const isOver = wait ? wait.reason !== putOff : putOff !== "notice";
  if (signal?.news || isOver) endSnooze(sessionId);
  const { snoozed, waiting } = useAttentionStore.getState();
  if (!wait) {
    if (waiting[sessionId] !== "notice") clearWaiting(sessionId);
  } else if (!(sessionId in snoozed)) {
    markWaiting(sessionId, wait.reason, wait.since);
  }
  if (signal?.news) notify(sessionId, signal.news, watched);
}

export function reportProgramStatus(
  sessionId: string,
  event: ProgramStatusEvent,
): void {
  const program =
    event.type === "report" ? programOf(sessionId) : programs.get(sessionId);
  if (!program) return;
  let signal: AttentionSignal | null;
  if (event.type === "report") signal = program.report(event.payload);
  else if (event.type === "prompt") signal = program.programEnded();
  else signal = program.reset();
  apply(sessionId, program, signal);
}

/**
 * What Claude Code writes about itself, for one that does not report to its
 * terminal. `null`: it has ended.
 */
export function observeProgram(
  sessionId: string,
  state: ObservedState | null,
  since?: number | null,
): void {
  const program = state ? programOf(sessionId) : programs.get(sessionId);
  if (!program) return;
  let signal = program.observe(state, since);
  const { from, to } = lastVisits.get(sessionId) ?? { from: 0, to: 0 };
  const seenFor = to - Math.max(from, since ?? Infinity);
  if (signal?.news === "finished" && seenFor >= SEEN_AFTER_MS) {
    // The user has seen that it ended, and has gone on since.
    program.markSeen();
    signal = null;
  }
  apply(sessionId, program, signal);
}

/** The user has looked at it since `from`, and no longer does. */
export function noteVisit(sessionId: string, from: number): void {
  const to = Date.now();
  if (to - from >= SEEN_AFTER_MS) lastVisits.set(sessionId, { from, to });
}

/** The terminal was closed or gets a fresh shell. */
export function forgetTerminal(sessionId: string): void {
  programs.delete(sessionId);
  lastVisits.delete(sessionId);
  lastNotices.delete(sessionId);
  endSnooze(sessionId);
  setActivity(sessionId, null);
  for (const key of [...lastSent.keys()]) {
    if (key.endsWith(`:${sessionId}`)) lastSent.delete(key);
  }
  clearWaiting(sessionId);
}

export function resetAttentionForTests(): void {
  programs.clear();
  lastVisits.clear();
  lastNotices.clear();
  lastSent.clear();
  for (const timer of snoozeTimers.values()) clearInterval(timer);
  snoozeTimers.clear();
  api = tauriNotificationsApi;
  useAttentionStore.setState({
    waiting: {},
    since: {},
    snoozed: {},
    programs: {},
    windowActive: true,
  });
}
