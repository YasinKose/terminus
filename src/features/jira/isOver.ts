import { runsClaude } from "@/features/claude/resume";
import { useAttentionStore } from "@/features/notifications/attention";
import { workState } from "@/features/sessions/rowState";
import { useTerminalStore } from "@/features/terminal/terminalStore";

/**
 * Whether Claude neither works nor asks in the terminal of an issue, so that it
 * can be given to another one. The button for that, the box that it opens, and
 * how long a failure counts all go by this: none of them is there without the
 * others.
 */
export function isOverIn(sessionId: string): boolean {
  const session = useTerminalStore.getState().sessions[sessionId];
  if (!runsClaude(session)) return true;
  const { waiting, programs } = useAttentionStore.getState();
  // It can have failed and still be open.
  const state = workState(session, waiting[sessionId], programs[sessionId]);
  return state === "failed";
}

export function useIsOver(sessionId: string): boolean {
  // Either store can change the answer, and only that is drawn again.
  useTerminalStore(() => isOverIn(sessionId));
  return useAttentionStore(() => isOverIn(sessionId));
}
