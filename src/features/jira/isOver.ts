import { runsClaude } from "@/features/claude/resume";
import { useAttentionStore } from "@/features/notifications/attention";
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
  // It can have failed and still be open. What the user has not seen there, such
  // as a bell, says nothing about what it does.
  const { programs } = useAttentionStore.getState();
  return programs[sessionId]?.state === "failed";
}

export function useIsOver(sessionId: string): boolean {
  // Either store can change the answer, and only that is drawn again.
  useTerminalStore(() => isOverIn(sessionId));
  return useAttentionStore(() => isOverIn(sessionId));
}
