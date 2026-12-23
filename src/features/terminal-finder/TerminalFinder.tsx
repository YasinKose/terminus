import {
  CornerDownLeft,
  Loader2,
  Sparkles,
  SquareTerminal,
} from "lucide-react";
import { useEffect, useId, useRef, useState, type MouseEvent } from "react";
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
import { useClaudeQuestion, type Answer } from "@/features/claude/question";
import { getClaudeApi } from "@/features/claude/resume";
import { openTerminal } from "@/features/notifications/openTerminal";
import {
  listTerminals,
  type KnownTerminal,
} from "@/features/sessions/everyTerminal";
import { useUiStore } from "@/features/ui/uiStore";
import { currentPane } from "@/features/workspaces/layout";
import { useWorkspaceStore } from "@/features/workspaces/workspaceStore";
import { reportError } from "@/lib/errors";
import { cn } from "@/lib/utils/cn";
import { describeTerminals, wordsOf } from "./terminals";

/** Going through the list quickly does not draw every terminal on the way. */
const PREVIEW_MS = 80;

type Result = { terminal: KnownTerminal; why: string | null };

/** WebKit tells only by this code that Enter took a word from an input method. */
const isComposing = (event: KeyboardEvent) =>
  event.isComposing || event.keyCode === 229;

/** Enter that is still held down must not answer what the terminal asks. */
function dropHeldEnter(): void {
  const options = { capture: true };
  const onKey = (event: KeyboardEvent) => {
    if (event.key !== "Enter") return;
    if (event.type === "keydown" && event.repeat) {
      event.preventDefault();
      event.stopImmediatePropagation();
      return;
    }
    window.removeEventListener("keydown", onKey, options);
    window.removeEventListener("keyup", onKey, options);
  };
  window.addEventListener("keydown", onKey, options);
  window.addEventListener("keyup", onKey, options);
}

/** The ones that are still open, in Claude's order. */
function resultsOf(answer: Answer): Result[] {
  if (answer.state !== "found") return [];
  const terminals = listTerminals();
  return answer.matches.flatMap(({ id, why }) => {
    const terminal = terminals.find(({ sessionId }) => sessionId === id);
    return terminal ? [{ terminal, why }] : [];
  });
}

/** Asks Claude which terminal is meant, and goes there. */
export function TerminalFinder() {
  const { t } = useTranslation();
  const open = useUiStore((s) => s.finderOpen);
  const previewed = useUiStore((s) => s.previewed);
  const setOpen = useUiStore((s) => s.setFinderOpen);
  const setPreviewed = useUiStore((s) => s.setPreviewed);
  /** The list leaves the terminals in sight. */
  const [hasList, setHasList] = useState(false);
  const choices = useRef(0);

  const close = () => {
    setPreviewed(null);
    setOpen(false);
  };

  const choose = ({ sessionId, title }: KnownTerminal) => {
    // It still stands there a moment after it was closed.
    if (!useUiStore.getState().finderOpen) return;
    const { activeWorkspaceId } = useWorkspaceStore.getState();
    if (activeWorkspaceId && currentPane(activeWorkspaceId) === sessionId) {
      toast.info(t("terminalFinder.alreadyHere", { name: title }));
    }
    const choice = (choices.current += 1);
    dropHeldEnter();
    // At once, or the one before it would get the keyboard until then.
    setPreviewed(sessionId);
    setOpen(false);
    openTerminal(sessionId)
      .catch((error) => reportError(t("errors.openTerminal"), error))
      // Until it is really open, what was there before would come back.
      .finally(() => {
        // Opened again meanwhile, it shows what was found or chosen since.
        if (choice !== choices.current) return;
        if (!useUiStore.getState().finderOpen) setPreviewed(null);
      });
  };

  return (
    <Dialog open={open} onOpenChange={(next) => (next ? setOpen(true) : close())}>
      <DialogContent
        showCloseButton={false}
        overlayClassName={cn(
          "transition-[background-color,backdrop-filter] duration-200",
          previewed && "bg-transparent backdrop-blur-none",
        )}
        className={cn(
          "gap-0 overflow-hidden p-0 transition-[top,translate] duration-200 ease-out motion-reduce:transition-none sm:max-w-[44rem] sm:p-0",
          hasList && "top-14 translate-y-0 border-ring/50",
        )}
        onEscapeKeyDown={(event) => {
          if (isComposing(event)) event.preventDefault();
        }}
        onMouseDown={(event) => {
          // The keyboard stays in the field.
          if (!(event.target instanceof HTMLInputElement)) {
            event.preventDefault();
          }
        }}
      >
        <DialogHeader className="sr-only">
          <DialogTitle>{t("terminalFinder.title")}</DialogTitle>
          <DialogDescription>{t("terminalFinder.description")}</DialogDescription>
        </DialogHeader>
        <FinderPanel onChoose={choose} onList={setHasList} />
      </DialogContent>
    </Dialog>
  );
}

function FinderPanel({
  onChoose,
  onList,
}: {
  onChoose: (terminal: KnownTerminal) => void;
  onList: (hasList: boolean) => void;
}) {
  const { t } = useTranslation();
  const listId = useId();
  const [text, setText] = useState("");
  const [activeId, setActiveId] = useState<string | null>(null);
  const [asked, setAsked] = useState(0);
  /** A single one is gone to at once, without a list. */
  const [isList, setIsList] = useState(false);
  const { answer, ask, cancel, reset } = useClaudeQuestion();
  const open = useUiStore((s) => s.finderOpen);
  const setPreviewed = useUiStore((s) => s.setPreviewed);
  // Terminals can be closed and moved while the list stands.
  useWorkspaceStore((s) => s.workspaces);
  const results = resultsOf(answer);
  const active = Math.max(
    0,
    results.findIndex(({ terminal }) => terminal.sessionId === activeId),
  );
  const isAsking = answer.state === "asking";
  const hasList = isList && results.length > 0;
  const shown = hasList ? results[active]!.terminal.sessionId : null;

  useEffect(() => {
    onList(hasList);
    return () => onList(false);
  }, [hasList, onList]);

  // It is still there while it fades out, and must do nothing more then.
  useEffect(() => {
    if (!open) cancel();
  }, [cancel, open]);

  useEffect(() => {
    if (!open) return;
    if (!shown) {
      setPreviewed(null);
      return;
    }
    const timer = setTimeout(() => setPreviewed(shown), PREVIEW_MS);
    return () => clearTimeout(timer);
  }, [open, setPreviewed, shown]);

  const submit = async () => {
    const request = text.trim();
    if (!request || isAsking) return;
    const words = wordsOf(request);
    setAsked(listTerminals().length);
    const next = await ask(async (number) =>
      getClaudeApi().findTerminals(
        number,
        request,
        words,
        await describeTerminals(words),
      ),
    );
    // Another question may have its answer already.
    if (!next) return;
    const found = resultsOf(next);
    setActiveId(found[0]?.terminal.sessionId ?? null);
    setIsList(found.length > 1);
    if (found.length === 1) onChoose(found[0]!.terminal);
  };

  const move = (to: number) => {
    const next = Math.max(0, Math.min(to, results.length - 1));
    setActiveId(results[next]?.terminal.sessionId ?? null);
    document
      .getElementById(`${listId}-${next}`)
      ?.scrollIntoView?.({ block: "nearest" });
  };

  const point = ({ nativeEvent }: MouseEvent, sessionId: string) => {
    // WebKit also reports a move when the list moves under a resting mouse.
    if (nativeEvent.movementX === 0 && nativeEvent.movementY === 0) return;
    setActiveId(sessionId);
  };

  return (
    <>
      <div className="flex h-14 items-center gap-2.5 px-4">
        {isAsking ? (
          <Loader2
            aria-hidden
            className="size-4 shrink-0 animate-spin text-primary motion-reduce:animate-none"
          />
        ) : (
          <Sparkles aria-hidden className="size-4 shrink-0 text-primary" />
        )}
        <Input
          autoFocus
          role="combobox"
          aria-expanded={hasList}
          aria-controls={listId}
          aria-activedescendant={hasList ? `${listId}-${active}` : undefined}
          name="terminal-finder"
          autoComplete="off"
          spellCheck={false}
          aria-label={t("terminalFinder.title")}
          placeholder={t("terminalFinder.placeholder")}
          className="h-12 border-0 bg-transparent px-0 text-sm shadow-none hover:border-0 focus-visible:border-0 focus-visible:bg-transparent focus-visible:shadow-none focus-visible:ring-0"
          value={text}
          onChange={(event) => {
            reset();
            setText(event.target.value);
          }}
          onKeyDown={(event) => {
            if (isComposing(event.nativeEvent)) return;
            if (event.key === "ArrowDown" && hasList) {
              event.preventDefault();
              move(active + 1);
            } else if (event.key === "ArrowUp" && hasList) {
              event.preventDefault();
              move(active - 1);
            } else if (event.key === "Enter") {
              event.preventDefault();
              // The keys that opened the field can still be held down.
              if (event.repeat) return;
              const result = results[active];
              if (result) onChoose(result.terminal);
              else void submit();
            }
          }}
        />
        <kbd className="rounded-md border border-border bg-muted px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">
          esc
        </kbd>
      </div>
      {hasList ? (
        <div
          id={listId}
          role="listbox"
          aria-label={t("terminalFinder.results")}
          className="max-h-[min(22rem,40dvh)] overflow-auto border-t border-border/80 p-2"
        >
          {results.map(({ terminal, why }, index) => (
            <div
              key={terminal.sessionId}
              id={`${listId}-${index}`}
              role="option"
              aria-selected={index === active}
              className={cn(
                "flex cursor-pointer items-start gap-2.5 rounded-lg px-2.5 py-2 text-xs",
                index === active
                  ? "bg-accent text-accent-foreground"
                  : "text-muted-foreground",
              )}
              onMouseMove={(event) => point(event, terminal.sessionId)}
              onClick={() => onChoose(terminal)}
            >
              <SquareTerminal aria-hidden className="mt-px size-3.5 shrink-0" />
              <span className="min-w-0 flex-1">
                <span className="flex items-baseline gap-2">
                  <span className="min-w-0 truncate font-medium text-foreground">
                    {terminal.title}
                  </span>
                  <span className="min-w-0 flex-1 truncate text-right text-[11px] text-muted-foreground">
                    {terminal.place}
                  </span>
                </span>
                {why ? (
                  <span className="mt-0.5 block truncate text-[11px] text-muted-foreground">
                    {why}
                  </span>
                ) : null}
              </span>
            </div>
          ))}
        </div>
      ) : null}
      <div className="flex min-h-9 items-center justify-between gap-3 border-t border-border/80 bg-chrome px-4 py-2 text-[11px] leading-4 text-muted-foreground">
        <span aria-live="polite" className="min-w-0 text-pretty">
          <Status answer={answer} asked={asked} found={results.length} />
        </span>
        <span className="flex shrink-0 items-center gap-2 text-[10px]">
          {hasList ? <span>{t("commandPalette.navigate")}</span> : null}
          <span className="flex items-center gap-1">
            <CornerDownLeft aria-hidden className="size-3" />
            {t(hasList ? "terminalFinder.open" : "terminalFinder.ask")}
          </span>
        </span>
      </div>
    </>
  );
}

function Status({
  answer,
  asked,
  found,
}: {
  answer: Answer;
  asked: number;
  found: number;
}) {
  const { t } = useTranslation();
  switch (answer.state) {
    case "none":
      return t("terminalFinder.note");
    case "asking":
      return t("terminalFinder.asking", { count: asked });
    case "found":
      if (answer.reply) return answer.reply;
      if (found === 0) return t("terminalFinder.nothing");
      return found > 1 ? t("terminalFinder.several") : null;
    case "timedOut":
      return t("claude.search.timedOut");
    case "noClaude":
      return t("claude.search.noClaude");
    case "failed":
      return t("claude.search.failed", { said: answer.said });
  }
}
