import { useEffect } from "react";
import { useTranslation } from "react-i18next";
import { useSessionMemory } from "@/features/sessions/sessionMemory";
import { agentTopic } from "@/features/terminal/agentTitle";
import {
  useTerminalStore,
  type TerminalSessionView,
} from "@/features/terminal/terminalStore";
import { reportError } from "@/lib/errors";
import { dismissResume, getClaudeApi, resumeClaude } from "./resume";

const CLAUDE = "Claude Code";
/** Claude moves to another session with /clear and /resume. */
export const TRACK_INTERVAL_MS = 5000;

const runsClaude = (session: TerminalSessionView | undefined) =>
  session?.foregroundProcessTitle === CLAUDE;

async function track(sessionId: string): Promise<void> {
  const claude = await getClaudeApi().sessionOf(sessionId);
  const session = useTerminalStore.getState().sessions[sessionId];
  // Claude may have ended while the answer was on its way.
  if (!claude || !runsClaude(session)) return;
  useSessionMemory.getState().remember(sessionId, {
    claude,
    claudeTitle: agentTopic(CLAUDE, session?.oscTitle ?? null) ?? undefined,
  });
}

function trackAll(): void {
  for (const [id, session] of Object.entries(
    useTerminalStore.getState().sessions,
  )) {
    if (!runsClaude(session)) continue;
    track(id).catch(() => {
      // The terminal was closed; its memory goes with it.
    });
  }
}

/** Keeps what is needed to name and continue terminals after a restart. */
export function ClaudeSessionHost() {
  const { t } = useTranslation();

  useEffect(() => {
    const unsubscribe = useTerminalStore.subscribe(({ sessions }, previous) => {
      if (sessions === previous.sessions) return;
      const memory = useSessionMemory.getState();
      for (const [id, session] of Object.entries(sessions)) {
        const before = previous.sessions[id];
        if (session === before) continue;
        // A new shell has no name of its own yet; the known one stays.
        if (before && session.title !== before.title) {
          const { title, fallbackTitle } = session;
          memory.remember(id, {
            title: title === fallbackTitle ? undefined : title,
          });
        }
        if (runsClaude(session) !== runsClaude(before)) {
          if (runsClaude(session)) trackAll();
          // Back at the prompt: the user is done with it.
          else dismissResume(id);
        }
        if (
          session.status === "running" &&
          before?.status !== "running" &&
          memory.entries[id]?.autoResume
        ) {
          memory.remember(id, { autoResume: undefined });
          resumeClaude(id).catch((error) =>
            reportError(t("claude.resume.failed"), error),
          );
        }
      }
    });
    const timer = setInterval(trackAll, TRACK_INTERVAL_MS);
    return () => {
      unsubscribe();
      clearInterval(timer);
    };
  }, [t]);

  return null;
}
