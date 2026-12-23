import { useEffect } from "react";
import { useTranslation } from "react-i18next";
import { observeProgram } from "@/features/notifications/attention";
import { useSessionMemory } from "@/features/sessions/sessionMemory";
import { useTerminalStore } from "@/features/terminal/terminalStore";
import { reportError } from "@/lib/errors";
import {
  dismissResume,
  forgetResume,
  resumeClaude,
  runsClaude,
  trackClaude,
} from "./resume";

/** Claude moves to another session with /clear and /resume. */
export const TRACK_INTERVAL_MS = 5000;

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
          if (runsClaude(session)) void trackClaude();
          // Back at the prompt: the user is done with it.
          else {
            dismissResume(id);
            observeProgram(id, null);
          }
        }
        if (session.status !== "running" || before?.status === "running") {
          continue;
        }
        forgetResume(id);
        if (memory.entries[id]?.autoResume) {
          memory.remember(id, { autoResume: undefined });
          // Saved first: after a crash it is an offer, no longer a promise.
          resumeClaude(id, { unasked: true, after: memory.flush() }).catch(
            (error) => reportError(t("claude.resume.failed"), error),
          );
        }
      }
    });
    const timer = setInterval(() => void trackClaude(), TRACK_INTERVAL_MS);
    return () => {
      unsubscribe();
      clearInterval(timer);
    };
  }, [t]);

  return null;
}
