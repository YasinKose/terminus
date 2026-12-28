import { useId, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Spinner } from "@/components/Spinner";
import { Button } from "@/components/ui/button";
import type { JiraRow } from "@/lib/tauri/jira";
import { oneAnswerPerKey } from "@/lib/utils/dropHeldKey";
import { isAskedSent, useJiraStore } from "./jiraStore";

const ACTION = "h-[27px] rounded-[7px] px-[11px] text-[12.5px]!";

/**
 * On a card that was put into another column: whether its issue is to have that
 * status. Only the first button sends something to Jira, by the way that the menu
 * of the issue has as well.
 */
export function CardQuestion({ row: { key, title, status } }: { row: JiraRow }) {
  const { t } = useTranslation();
  const isSending = useJiraStore(isAskedSent);
  const { move, putBack } = useJiraStore.getState();
  const said = useId();
  const frame = useRef<HTMLDivElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const progress = useRef<HTMLParagraphElement>(null);
  /** The user has confirmed it, and comes back to the tab. */
  const [isOld] = useState(isSending);
  useLayoutEffect(() => {
    if (isOld) return;
    // The next key then changes nothing, and Escape is for the question.
    (cancel.current ?? progress.current)?.focus({ preventScroll: true });
    const card = frame.current?.closest("li");
    card?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  }, [isOld, isSending]);

  return (
    <div
      ref={frame}
      role="group"
      aria-label={`${key}: ${title}`}
      data-jira-question
      className="cursor-default border-t border-border/50 px-[11px] pt-[9px] pb-[11px]"
      onKeyDownCapture={oneAnswerPerKey.onKeyDownCapture}
    >
      <div id={said}>
        <p className="font-semibold text-pretty break-words">
          {t("jira.status.question", { status: status.name })}
        </p>
        <p className="mt-px text-[12.5px] text-pretty text-muted-foreground">
          {t("jira.status.consequence")}
        </p>
      </div>
      {isSending ? (
        <p
          ref={progress}
          role="status"
          tabIndex={-1}
          className="mt-[9px] flex h-[27px] items-center gap-2 text-muted-foreground outline-none"
        >
          <Spinner />
          {t("jira.status.sending")}
        </p>
      ) : (
        <div className="mt-[9px] flex flex-wrap gap-1.5">
          <Button
            type="button"
            size="sm"
            className={ACTION}
            aria-describedby={said}
            onClick={({ detail }) => {
              // Not by the second click of something else.
              if (detail <= 1) void move(key, status.name);
            }}
          >
            {t("jira.status.confirm")}
          </Button>
          <Button
            ref={cancel}
            type="button"
            size="sm"
            variant="outline"
            className={ACTION}
            aria-describedby={said}
            onClick={putBack}
          >
            {t("jira.status.leave")}
          </Button>
        </div>
      )}
    </div>
  );
}
