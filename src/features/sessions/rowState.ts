import type {
  AttentionReason,
  ProgramActivity,
} from "@/features/notifications/programStatus";
import type { TerminalSessionView } from "@/features/terminal/terminalStore";

export type RowState =
  | AttentionReason
  | "working"
  | "active"
  | "unread"
  | "quiet"
  | "exited"
  | "stopped"
  | "notStarted";

/** The one thing a row says about its terminal, the most urgent first. */
export function rowState(
  session:
    | (Pick<TerminalSessionView, "status" | "activity" | "unread"> &
        Partial<Pick<TerminalSessionView, "foregroundProcessTitle">>)
    | undefined,
  waiting: AttentionReason | undefined,
  program: ProgramActivity | undefined,
  isStopped = false,
): RowState {
  if (waiting === "blocked" || program?.state === "blocked") return "blocked";
  if (session?.status === "error") return "failed";
  if (waiting) return waiting;
  if (!session) return isStopped ? "stopped" : "notStarted";
  if (session.status === "exited") return "exited";
  if (program?.state === "working") return "working";
  if (session.activity === "active") return "active";
  return session.unread ? "unread" : "quiet";
}

/**
 * The same for one that asks how it goes there: not what is on the screen.
 * An agent that says nothing about itself is not taken for an idle one.
 */
export type WorkState = RowState | "idle" | "unknown";

export function workState(...facts: Parameters<typeof rowState>): WorkState {
  const state = rowState(...facts);
  const [session, , { state: program } = {}] = facts;
  if (!["active", "unread", "quiet"].includes(state)) return state;
  if (!program) {
    const isAgent = Boolean(session?.foregroundProcessTitle);
    return isAgent && state === "quiet" ? "unknown" : state;
  }
  // It has ended its turn, and the user knows.
  return program === "failed" ? "failed" : "idle";
}
