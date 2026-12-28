import { useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { DotMark } from "@/components/DotMark";
import { Button } from "@/components/ui/button";
import { useOverlays } from "@/components/ui/overlay-mark";
import type { SessionMemory } from "@/features/sessions/sessionMemory";
import { mayTakeKeyboard } from "./mayTakeKeyboard";
import { startAgain } from "./stopped";
import { useTerminalStore } from "./terminalStore";

/** Stands where a terminal was that the user stopped, and starts it again. */
export function StoppedTerminal({
  sessionId,
  projectId,
  memory,
  focused,
}: {
  sessionId: string;
  projectId: string;
  memory: SessionMemory;
  focused: boolean;
}) {
  const { t } = useTranslation();
  const button = useRef<HTMLButtonElement>(null);
  // Its programs are still ending, and a new shell would end with them.
  const isEnding = useTerminalStore((s) => sessionId in s.sessions);
  const { claude, claudeTitle, cwd } = memory;

  const wasFocused = useRef(false);
  useEffect(() => {
    const isNews = focused && !wasFocused.current;
    wasFocused.current = focused;
    if (!focused || isEnding || !mayTakeKeyboard()) return;
    // While its programs ended, the user can have begun to write elsewhere.
    const isFree =
      useOverlays.getState().open === 0 &&
      (document.activeElement ?? document.body).contains(button.current);
    if (isNews || isFree) button.current?.focus();
  }, [focused, isEnding]);

  return (
    <section
      data-stopped-terminal={sessionId}
      aria-label={t("terminal.stopped.title")}
      className="flex h-full min-h-0 w-full flex-col items-center overflow-y-auto bg-surface-sunken p-4 text-center"
      onClick={() => {
        // A click selects a terminal, and its text can be copied.
        if (window.getSelection()?.isCollapsed !== false) {
          button.current?.focus();
        }
      }}
    >
      <div className="my-auto flex w-full max-w-sm flex-col items-center">
        <DotMark shape="bars" className="size-5 text-muted-foreground" />
        <p role="status" className="mt-3 text-sm font-medium text-foreground">
          {t(isEnding ? "terminal.stopped.ending" : "terminal.stopped.title")}
        </p>
        {claude ? (
          <p className="mt-1 line-clamp-2 text-xs leading-5 break-words text-muted-foreground">
            {t("claude.resume.session")}{" "}
            <span className="font-medium text-foreground" translate="no">
              {claudeTitle ?? t("claude.untitled")}
            </span>
          </p>
        ) : null}
        {cwd ? (
          <p
            className="mt-1 max-w-full font-mono text-[11px] leading-4 break-all text-muted-foreground"
            translate="no"
          >
            {cwd}
          </p>
        ) : null}
        <Button
          ref={button}
          type="button"
          size="sm"
          className="mt-4 h-auto min-h-8 max-w-full shrink py-1 whitespace-normal"
          disabled={isEnding}
          onKeyDown={(event) => {
            // The key that stopped it can still be down.
            if (event.repeat) event.preventDefault();
          }}
          onClick={() => startAgain(sessionId, projectId)}
        >
          {t(claude ? "claude.resume.continue" : "terminal.stopped.start")}
        </Button>
        {isEnding ? null : (
          <p className="mt-3 text-[11px] leading-4 text-muted-foreground">
            {t("terminal.stopped.description")}
          </p>
        )}
      </div>
    </section>
  );
}
