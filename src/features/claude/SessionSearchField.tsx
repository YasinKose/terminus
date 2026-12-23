import { LoaderCircle, Search, Sparkles } from "lucide-react";
import { useId } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils/cn";
import type { SessionSearch } from "./sessionSearch";

export function SessionSearchField({ search }: { search: SessionSearch }) {
  const { t } = useTranslation();
  const noteId = useId();
  const { text, setText, smart, setSmart, answer, ask, cancel } = search;
  const asking = answer.state === "asking";

  return (
    <div role="search" className="space-y-2">
      <div className="flex items-start gap-2">
        {smart ? (
          <textarea
            autoFocus
            rows={2}
            maxLength={2000}
            readOnly={asking}
            value={text}
            aria-label={t("claude.search.smartLabel")}
            aria-describedby={noteId}
            placeholder={t("claude.search.smartPlaceholder")}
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
        ) : (
          <div className="relative min-w-0 flex-1">
            <Search
              aria-hidden
              className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground"
            />
            <Input
              type="search"
              value={text}
              aria-label={t("claude.search.label")}
              placeholder={t("claude.search.placeholder")}
              className="pl-8"
              onChange={(event) => setText(event.target.value)}
            />
          </div>
        )}
        <Button
          type="button"
          variant="outline"
          aria-pressed={smart}
          className={cn(
            "shrink-0",
            smart && "border-primary/60 bg-primary/15 text-foreground",
          )}
          onClick={() => setSmart(!smart)}
        >
          <Sparkles aria-hidden className={cn(smart && "text-primary")} />
          {t("claude.search.smart")}
        </Button>
      </div>
      {smart ? (
        <div className="flex items-center justify-between gap-3">
          <p id={noteId} className="min-w-0 text-xs text-muted-foreground">
            {t("claude.search.note")}
          </p>
          {asking ? (
            <Button type="button" size="sm" variant="outline" onClick={cancel}>
              {t("claude.search.cancel")}
            </Button>
          ) : (
            <Button
              type="button"
              size="sm"
              disabled={!text.trim()}
              onClick={ask}
            >
              {t("claude.search.ask")}
            </Button>
          )}
        </div>
      ) : null}
      <div role="status" className="text-xs empty:hidden">
        {asking ? (
          <span className="flex items-center gap-2 text-muted-foreground">
            <LoaderCircle
              aria-hidden
              className="size-3.5 animate-spin motion-reduce:animate-none"
            />
            {t("claude.search.asking")}
          </span>
        ) : answer.state === "found" ? (
          <span className="text-muted-foreground">
            {t("claude.search.found", { count: search.shown.length })}
          </span>
        ) : answer.state === "failed" ? (
          <span className="text-destructive">
            {t("claude.search.failed", { said: answer.said })}
          </span>
        ) : answer.state === "timedOut" || answer.state === "noClaude" ? (
          <span className="text-destructive">
            {t(`claude.search.${answer.state}`)}
          </span>
        ) : null}
      </div>
    </div>
  );
}
