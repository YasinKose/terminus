import { CornerDownLeft, Loader2, Search, SquareTerminal } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { reportError } from "@/lib/errors";
import { cn } from "@/lib/utils/cn";
import { foldCase } from "@/lib/utils/foldCase";
import {
  goToText,
  useTerminalsSearch,
  type FoundTerminal,
  type FoundText,
} from "./terminalsSearch";

export type TerminalsSearchDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
};

export function TerminalsSearchDialog({
  open,
  onOpenChange,
}: TerminalsSearchDialogProps) {
  const { t } = useTranslation();
  /** The keyboard goes to the terminal that was chosen, not back. */
  const chosen = useRef(false);

  const choose = (terminal: FoundTerminal, found: FoundText) => {
    chosen.current = true;
    onOpenChange(false);
    goToText(terminal.sessionId, found).then(
      () => {
        if (found.by && terminal.wholeScreen) {
          toast.info(t("terminal.wholeScreen.title"), {
            id: "whole-screen",
            description: t("terminal.wholeScreen.search"),
          });
        }
      },
      (error) => reportError(t("errors.openTerminal"), error),
    );
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        showCloseButton={false}
        className="gap-0 overflow-hidden p-0 sm:max-w-[44rem] sm:p-0"
        onOpenAutoFocus={() => {
          chosen.current = false;
        }}
        onCloseAutoFocus={(event) => {
          if (chosen.current) event.preventDefault();
        }}
      >
        <DialogHeader className="sr-only">
          <DialogTitle>{t("terminalSearch.title")}</DialogTitle>
          <DialogDescription>{t("terminalSearch.description")}</DialogDescription>
        </DialogHeader>
        <SearchPanel onChoose={choose} />
      </DialogContent>
    </Dialog>
  );
}

function SearchPanel({
  onChoose,
}: {
  onChoose: (terminal: FoundTerminal, found: FoundText) => void;
}) {
  const { t } = useTranslation();
  const listId = useId();
  const [text, setText] = useState("");
  const [active, setActive] = useState(0);
  const result = useTerminalsSearch(text);
  const rows = result.found.flatMap((terminal) =>
    terminal.texts.map((found) => ({ terminal, found })),
  );
  const isCurrent = result.text === text.trim();

  useEffect(() => {
    setActive(0);
  }, [result.text]);

  const move = (to: number) => {
    const next = Math.max(0, Math.min(to, rows.length - 1));
    setActive(next);
    document
      .getElementById(`${listId}-${next}`)
      ?.scrollIntoView?.({ block: "nearest" });
  };

  let index = -1;
  return (
    <>
      <div className="flex h-13 items-center gap-2 border-b border-border/90 px-3 transition-[background-color,border-color] duration-150 focus-within:border-ring/55 focus-within:bg-surface/35">
        {result.searching ? (
          <Loader2
            aria-hidden
            className="size-4 shrink-0 animate-spin text-muted-foreground motion-reduce:animate-none"
          />
        ) : (
          <Search
            aria-hidden
            className="size-4 shrink-0 text-muted-foreground"
          />
        )}
        <Input
          autoFocus
          role="combobox"
          aria-expanded={rows.length > 0}
          aria-controls={listId}
          aria-activedescendant={
            rows.length > 0 ? `${listId}-${active}` : undefined
          }
          name="terminals-search"
          autoComplete="off"
          spellCheck={false}
          aria-label={t("terminalSearch.title")}
          placeholder={t("terminalSearch.placeholder")}
          className="h-11 border-0 bg-transparent px-0 shadow-none hover:border-0 focus-visible:border-0 focus-visible:bg-transparent focus-visible:shadow-none focus-visible:ring-0"
          value={text}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) return;
            if (event.key === "ArrowDown") {
              event.preventDefault();
              move(active + 1);
            } else if (event.key === "ArrowUp") {
              event.preventDefault();
              move(active - 1);
            } else if (event.key === "Enter") {
              event.preventDefault();
              const row = isCurrent ? rows[active] : undefined;
              if (row) onChoose(row.terminal, row.found);
            }
          }}
        />
        <kbd className="rounded-md border border-border bg-muted px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">
          esc
        </kbd>
      </div>
      <div
        id={listId}
        role="listbox"
        aria-label={t("terminalSearch.results")}
        className="max-h-[min(28rem,60dvh)] min-h-24 overflow-auto p-2"
      >
        {rows.length === 0 ? (
          <p className="px-4 py-9 text-center text-xs leading-5 text-muted-foreground">
            {result.text && !result.searching
              ? t("terminalSearch.none")
              : t("terminalSearch.description")}
          </p>
        ) : (
          result.found.map((terminal) => (
            <div
              key={terminal.sessionId}
              role="group"
              aria-label={`${terminal.title}, ${terminal.place}`}
              className="mb-2 last:mb-0"
            >
              <div className="flex items-baseline gap-2 px-2.5 py-1 text-[11px] text-muted-foreground">
                <SquareTerminal
                  aria-hidden
                  className="size-3 shrink-0 self-center"
                />
                <span className="min-w-0 truncate font-medium text-foreground">
                  {terminal.title}
                </span>
                <span className="min-w-0 flex-1 truncate">{terminal.place}</span>
                <span className="shrink-0 tabular-nums">
                  {t("terminalSearch.count", { count: terminal.count })}
                </span>
              </div>
              {terminal.texts.map((found) => {
                index += 1;
                const row = index;
                return (
                  <div
                    key={row}
                    id={`${listId}-${row}`}
                    role="option"
                    aria-selected={row === active}
                    className={cn(
                      "flex cursor-pointer items-baseline gap-2 rounded-lg px-2.5 py-1.5 text-xs",
                      row === active
                        ? "bg-accent text-accent-foreground"
                        : "text-muted-foreground",
                    )}
                    onMouseMove={() => setActive(row)}
                    onClick={() => onChoose(terminal, found)}
                  >
                    {found.by ? (
                      <span className="w-12 shrink-0 text-[10px] text-muted-foreground">
                        {t(`terminalSearch.by.${found.by}`)}
                      </span>
                    ) : null}
                    <span className="min-w-0 flex-1 truncate font-mono">
                      <Marked text={found.text} wanted={result.text} />
                    </span>
                  </div>
                );
              })}
            </div>
          ))
        )}
      </div>
      <div className="flex h-9 items-center justify-between border-t border-border/80 bg-chrome px-3 text-[10px] text-muted-foreground">
        <span aria-live="polite" className="tabular-nums">
          {result.text
            ? t("terminalSearch.terminals", { count: result.found.length })
            : ""}
        </span>
        <span className="flex items-center gap-2">
          <span>{t("commandPalette.navigate")}</span>
          <span className="flex items-center gap-1">
            <CornerDownLeft aria-hidden className="size-3" />
            {t("terminalSearch.open")}
          </span>
        </span>
      </div>
    </>
  );
}

function Marked({ text, wanted }: { text: string; wanted: string }) {
  const at = foldCase(text).indexOf(foldCase(wanted));
  if (at < 0) return text;
  const end = at + wanted.length;
  return (
    <>
      {text.slice(0, at)}
      <mark className="rounded-sm bg-primary/30 text-foreground">
        {text.slice(at, end)}
      </mark>
      {text.slice(end)}
    </>
  );
}
