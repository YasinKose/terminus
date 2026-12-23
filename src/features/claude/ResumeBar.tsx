import { XIcon } from "@/components/icons";
import { useTranslation } from "react-i18next";
import { useSessionMemory } from "@/features/sessions/sessionMemory";
import { showSession } from "@/features/sessions/sessionActions";
import { useTerminalStore } from "@/features/terminal/terminalStore";
import { reportError } from "@/lib/errors";
import { dismissResume, resumeClaude, useClaudeResume } from "./resume";

/** Offers to go on with the Claude session that ran before the restart. */
export function ResumeBar({ sessionId }: { sessionId: string }) {
  const { t } = useTranslation();
  const memory = useSessionMemory((s) => s.entries[sessionId]);
  const lastTry = useClaudeResume((s) => s.tries[sessionId]);
  const atPrompt = useTerminalStore((s) => {
    const session = s.sessions[sessionId];
    return session?.status === "running" && !session.foregroundProcessTitle;
  });
  if (!memory?.claude || memory.autoResume || !atPrompt) return null;
  if (lastTry === "started") return null;
  const cannot = lastTry === "missing" || lastTry === "wrongShell";

  // With the keyboard, another pane can still be the selected one.
  const select = () => showSession(sessionId);

  return (
    <div
      role="status"
      className="flex shrink-0 items-center gap-2 border-b border-border bg-surface-raised py-1 pr-1 pl-2.5 text-xs"
    >
      <span className="min-w-0 flex-1 truncate text-muted-foreground">
        {lastTry ? (
          t(`claude.resume.${lastTry}`)
        ) : (
          <>
            {t("claude.resume.session")}{" "}
            <span className="font-medium text-foreground">
              {memory.claudeTitle ?? t("claude.untitled")}
            </span>
          </>
        )}
      </span>
      {cannot ? null : (
        <button
          type="button"
          className="h-6 shrink-0 rounded-md bg-primary px-2 font-medium text-primary-foreground outline-none transition-opacity duration-150 hover:opacity-90 focus-visible:ring-2 focus-visible:ring-ring"
          onClick={() => {
            resumeClaude(sessionId, { after: select() }).catch((error) =>
              reportError(t("claude.resume.failed"), error),
            );
          }}
        >
          {t(
            lastTry === "used"
              ? "claude.resume.startOver"
              : "claude.resume.continue",
          )}
        </button>
      )}
      <button
        type="button"
        aria-label={t("claude.resume.dismiss")}
        title={t("claude.resume.dismiss")}
        className="inline-flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground outline-none transition-colors duration-150 hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
        onClick={() => {
          dismissResume(sessionId);
          select().catch((error) => reportError(t("errors.openTerminal"), error));
        }}
      >
        <XIcon aria-hidden className="size-3.5" />
      </button>
    </div>
  );
}
