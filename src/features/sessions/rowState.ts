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
  | "notStarted";

/** The one thing a row says about its terminal, the most urgent first. */
export function rowState(
  session:
    | Pick<TerminalSessionView, "status" | "activity" | "unread">
    | undefined,
  waiting: AttentionReason | undefined,
  program: ProgramActivity | undefined,
): RowState {
  if (waiting === "blocked" || program?.state === "blocked") return "blocked";
  if (session?.status === "error") return "failed";
  if (waiting) return waiting;
  if (!session) return "notStarted";
  if (session.status === "exited") return "exited";
  if (program?.state === "working") return "working";
  if (session.activity === "active") return "active";
  return session.unread ? "unread" : "quiet";
}
