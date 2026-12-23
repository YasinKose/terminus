import { Sparkles } from "lucide-react";
import { useId, useRef } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import type { SessionSearch } from "./sessionSearch";

export function SessionSearchField({ search }: { search: SessionSearch }) {
  const { t } = useTranslation();
  const noteId = useId();
  const field = useRef<HTMLTextAreaElement>(null);
  const { text, setText, answer, ask, cancel } = search;
  const asking = answer.state === "asking";

  return (
    <div role="search" className="space-y-2">
      <div className="flex items-stretch gap-2">
        <textarea
          ref={field}
          autoFocus
          rows={2}
          maxLength={2000}
          readOnly={asking}
          value={text}
          aria-label={t("claude.search.label")}
          aria-describedby={noteId}
          placeholder={t("claude.search.placeholder")}
          className="min-w-0 flex-1 resize-none rounded-lg border border-input bg-surface-sunken/65 px-3 py-2 text-sm outline-none transition-[border-color,box-shadow] duration-150 placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/35"
          onChange={(event) => setText(event.target.value)}
          onKeyDown={(event) => {
            if (
              event.key !== "Enter" ||
              event.shiftKey ||
              event.nativeEvent.isComposing
            ) {
              return;
            }
            event.preventDefault();
            if (!asking) ask();
          }}
        />
        {asking ? (
          // Not one button that changes: the answer can come during a click.
          <Button
            key="cancel"
            type="button"
            variant="outline"
            className="h-auto shrink-0"
            onClick={() => {
              field.current?.focus();
              cancel();
            }}
          >
            {t("claude.search.cancel")}
          </Button>
        ) : (
          <Button
            key="ask"
            type="button"
            className="h-auto shrink-0"
            disabled={!text.trim()}
            onClick={() => {
              field.current?.focus();
              ask();
            }}
          >
            <Sparkles aria-hidden />
            {t("claude.search.ask")}
          </Button>
        )}
      </div>
      <p id={noteId} className="text-xs text-muted-foreground">
        {t("claude.search.note")}
      </p>
      {/* Always there: screen readers only announce what changes in it. */}
      <div role="status" className="text-sm">
        {asking ? (
          <p className="sr-only">
            {t("claude.search.asking", { count: search.shown.length })}
          </p>
        ) : answer.state === "found" ? (
          <div className="flex items-start gap-2 rounded-lg bg-primary/10 px-3 py-2">
            <Sparkles
              aria-hidden
              className="mt-0.5 size-4 shrink-0 text-primary"
            />
            <p className="min-w-0 flex-1 break-words">
              {answer.reply ??
                t("claude.search.found", { count: search.shown.length })}
            </p>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="-my-1 shrink-0"
              onClick={() => {
                field.current?.focus();
                setText("");
              }}
            >
              {t("claude.search.showAll")}
            </Button>
          </div>
        ) : answer.state === "failed" ? (
          <p className="text-destructive">
            {t("claude.search.failed", { said: answer.said })}
          </p>
        ) : answer.state === "timedOut" || answer.state === "noClaude" ? (
          <p className="text-destructive">
            {t(`claude.search.${answer.state}`)}
          </p>
        ) : null}
      </div>
    </div>
  );
}
