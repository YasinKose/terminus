import { create } from "zustand";
import { useOverlays } from "@/components/ui/overlay-mark";
import i18n from "@/i18n";
import {
  tauriNotificationsApi,
  type NotificationsApi,
} from "@/lib/tauri/notifications";
import { reportError } from "@/lib/errors";
import { useProjectStore } from "@/features/projects/projectStore";
import { useSettingsStore } from "@/features/settings/settingsStore";
import { useSourcePreviewStore } from "@/features/source-preview/sourcePreviewStore";
import { currentSessionTitle } from "@/features/sessions/sessionTitle";
import { useUiStore } from "@/features/ui/uiStore";
import { useWorkspaceStore } from "@/features/workspaces/workspaceStore";
import { findTerminal } from "./findTerminal";
import {
  createProgramStatus,
  type AttentionReason,
  type AttentionSignal,
  type ProgramActivity,
  type ProgramStatus,
  type ProgramStatusEvent,
} from "./programStatus";

/**
 * Which terminals wait for the user. Kept outside the terminal components, so
 * it survives switching to another project, which unmounts them.
 */
type AttentionStoreState = {
  waiting: Record<string, AttentionReason>;
  /** What the program in a terminal reports to be doing. */
  programs: Record<string, ProgramActivity>;
  /** Whether Terminus is the app the user works in. */
  windowActive: boolean;
};

export const useAttentionStore = create<AttentionStoreState>(() => ({
  waiting: {},
  programs: {},
  windowActive: true,
}));

let api: NotificationsApi = tauriNotificationsApi;
const programs = new Map<string, ProgramStatus>();

/** A program can write reports far faster than anyone reads notifications. */
const REPEAT_AFTER_MS = 3000;
const lastSent = new Map<string, number>();

export function setNotificationsApi(next: NotificationsApi): void {
  api = next;
}

/**
 * The pane the user can be looking at: a selected pane alone is not enough,
 * because another app may be in front or something may cover it.
 */
export function getWatchedPane(): string | null {
  return useOverlays.getState().open > 0 ? null : getPaneInFront();
}

/** The same, but a dialog or menu may be open over it. */
export function getPaneInFront(): string | null {
  if (!useAttentionStore.getState().windowActive) return null;
  if (useSettingsStore.getState().settingsOpen) return null;
  if (useSourcePreviewStore.getState().active) return null;
  const { activeWorkspaceId, workspaces } = useWorkspaceStore.getState();
  const workspace = workspaces.find(({ id }) => id === activeWorkspaceId);
  if (!workspace?.activePaneId) return null;
  const maximised = useUiStore.getState().focusedPanes[workspace.id];
  if (maximised && maximised !== workspace.activePaneId) return null;
  return workspace.activePaneId;
}

function clearWaiting(sessionId: string): void {
  useAttentionStore.setState((state) => {
    if (!(sessionId in state.waiting)) return state;
    const { [sessionId]: _seen, ...waiting } = state.waiting;
    return { waiting };
  });
}

/** A question stays open until it is answered, even after it was seen. */
function isBlocked(sessionId: string): boolean {
  return programs.get(sessionId)?.activity()?.state === "blocked";
}

export function markPaneSeen(sessionId: string): void {
  programs.get(sessionId)?.markSeen();
  if (!isBlocked(sessionId)) clearWaiting(sessionId);
}

function setActivity(
  sessionId: string,
  activity: ProgramActivity | null,
): void {
  useAttentionStore.setState((state) => {
    const current = state.programs[sessionId];
    if (
      current?.state === activity?.state &&
      current?.message === activity?.message
    ) {
      return state;
    }
    const { [sessionId]: _previous, ...others } = state.programs;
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

function markWaiting(sessionId: string, reason: AttentionReason): void {
  useAttentionStore.setState((state) => {
    const current = state.waiting[sessionId];
    if (current === reason || (current && reason === "notice")) return state;
    return { waiting: { ...state.waiting, [sessionId]: reason } };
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
  api
    .notify({
      sessionId,
      reason,
      title: i18n.t(`notifications.reasons.${reason}`),
      body: describeTerminal(sessionId),
    })
    .catch((error) => reportError(i18n.t("errors.notify"), error));
}

/** A program explicitly asked for the user. */
export function signalAttention(
  sessionId: string,
  reason: AttentionReason,
): void {
  const watched = getWatchedPane() === sessionId;
  if (!watched) markWaiting(sessionId, reason);
  notify(sessionId, reason, watched);
}

/** Shells also ring the bell for failed completions, so it only marks the pane. */
export function signalBell(sessionId: string): void {
  if (getWatchedPane() !== sessionId) markWaiting(sessionId, "notice");
}

export function reportProgramStatus(
  sessionId: string,
  event: ProgramStatusEvent,
): void {
  let program = programs.get(sessionId);
  if (!program) {
    if (event.type !== "report" || !isOpen(sessionId)) return;
    program = createProgramStatus();
    programs.set(sessionId, program);
  }
  let signal: AttentionSignal | null;
  if (event.type === "report") signal = program.report(event.payload);
  else if (event.type === "prompt") signal = program.programEnded();
  else signal = program.reset();
  const watched = getWatchedPane() === sessionId;
  if (signal && watched) program.markSeen();
  setActivity(sessionId, program.activity());
  const reason = isBlocked(sessionId) ? "blocked" : program.unseen();
  if (reason) markWaiting(sessionId, reason);
  else if (useAttentionStore.getState().waiting[sessionId] !== "notice") {
    clearWaiting(sessionId);
  }
  if (signal?.news) notify(sessionId, signal.news, watched);
}

/** The terminal was closed or gets a fresh shell. */
export function forgetTerminal(sessionId: string): void {
  programs.delete(sessionId);
  setActivity(sessionId, null);
  for (const key of [...lastSent.keys()]) {
    if (key.endsWith(`:${sessionId}`)) lastSent.delete(key);
  }
  clearWaiting(sessionId);
}

export function resetAttentionForTests(): void {
  programs.clear();
  lastSent.clear();
  api = tauriNotificationsApi;
  useAttentionStore.setState({ waiting: {}, programs: {}, windowActive: true });
}
