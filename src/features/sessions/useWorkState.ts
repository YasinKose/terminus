import { useAttentionStore } from "@/features/notifications/attention";
import { useIsStopped } from "@/features/terminal/stopped";
import { useTerminalStore } from "@/features/terminal/terminalStore";
import { rowState, workState, type RowState, type WorkState } from "./rowState";

/** What the list says about a terminal. */
export function useRowState(sessionId: string): RowState {
  const session = useTerminalStore((s) => s.sessions[sessionId]);
  const waiting = useAttentionStore((s) => s.waiting[sessionId]);
  const program = useAttentionStore((s) => s.programs[sessionId]);
  return rowState(session, waiting, program, useIsStopped(sessionId));
}

/** How it goes in a terminal, since when, and what its program asks. */
export function useWorkState(sessionId: string): {
  state: WorkState;
  since: number | undefined;
  question: string | null | undefined;
} {
  const session = useTerminalStore((s) => s.sessions[sessionId]);
  const waiting = useAttentionStore((s) => s.waiting[sessionId]);
  const program = useAttentionStore((s) => s.programs[sessionId]);
  const waitsSince = useAttentionStore((s) => s.since[sessionId]);
  const isStopped = useIsStopped(sessionId);
  const state = workState(session, waiting, program, isStopped);
  return {
    state,
    since: waitsSince ?? program?.since,
    question: state === "blocked" ? program?.message : null,
  };
}
