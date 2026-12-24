import { useEffect } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { observeProgram } from "@/features/notifications/attention";
import { useSessionMemory } from "@/features/sessions/sessionMemory";
import { useTerminalStore } from "@/features/terminal/terminalStore";
import { isBeingStopped } from "@/features/terminal/stopped";
import { reportError } from "@/lib/errors";
import {
  claudeEnded,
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
        if (session.status === "closing" || isBeingStopped(id)) continue;
        // A new shell has no name of its own yet; the known one stays.
        if (before && session.title !== before.title) {
          const { title, fallbackTitle } = session;
          memory.remember(id, {
            title: title === fallbackTitle ? undefined : title,
          });
        }
        if (before?.status === "closing") {
          // Terminus ended it and could not remove it; it can still go on.
          observeProgram(id, null);
        } else if (runsClaude(session) !== runsClaude(before)) {
          if (runsClaude(session)) void trackClaude();
          else {
            claudeEnded(id);
            observeProgram(id, null);
          }
        }
        if (session.status !== "running" || before?.status === "running") {
          continue;
        }
        forgetResume(id);
        const { autoResume, stopped, claude, cwd } = memory.entries[id] ?? {};
        if (!autoResume && !stopped) continue;
        if (cwd && session.cwd && session.cwd !== cwd) {
          toast.warning(
            t("terminal.stopped.otherFolder", { now: session.cwd, folder: cwd }),
          );
        }
        memory.remember(id, {
          autoResume: undefined,
          stopped: undefined,
          cwd: undefined,
        });
        // Saved first: after a crash it is an offer, no longer a promise.
        const saved = memory.flush();
        if (claude) {
          resumeClaude(id, {
            unasked: true,
            afterStop: stopped,
            after: saved,
          }).catch((error) => reportError(t("claude.resume.failed"), error));
        } else {
          // It is tried again with the next change.
          saved.catch((error) => console.warn("still noted as stopped", error));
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
