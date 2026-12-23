import { getClaudeApi, runsClaude } from "@/features/claude/resume";
import { useAttentionStore } from "@/features/notifications/attention";
import { shownTerminal } from "@/features/notifications/goToTerminal";
import { useTerminalStore } from "@/features/terminal/terminalStore";
import { useUiStore } from "@/features/ui/uiStore";
import { canAnswer } from "./pass";

/** Whether a Claude waits there for an answer. */
export const useAsks = (sessionId: string): boolean => {
  const isBlocked = useAttentionStore((s) => s.waiting[sessionId] === "blocked");
  const isClaude = useTerminalStore((s) => runsClaude(s.sessions[sessionId]));
  return isBlocked && isClaude;
};

/**
 * The user came for this terminal: if its Claude has a question that can be
 * answered in the window, that opens too. Permissions are given in the terminal.
 */
export async function openItsQuestion(sessionId: string): Promise<void> {
  if (!runsClaude(useTerminalStore.getState().sessions[sessionId])) return;
  // Then only the terminal is shown, which is what the user asked for.
  const look = await getClaudeApi()
    .look(sessionId)
    .catch((error: unknown) => {
      console.warn("could not look for a question", error);
      return null;
    });
  if (look?.asks?.kind !== "questions" || !canAnswer(look, look.asks)) return;
  // The user has gone elsewhere meanwhile.
  if (shownTerminal() !== sessionId) return;
  useUiStore.getState().openQuestions(sessionId);
}
