import {
  ArrowElbowDownLeftIcon,
  MagnifyingGlassIcon,
} from "@/components/icons";
import { Spinner } from "@/components/Spinner";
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
import {
  failureOf,
  useClaudeQuestion,
  type Answer,
} from "@/features/claude/question";
import { getClaudeApi } from "@/features/claude/resume";
import { focusAgain, hadKeyboard } from "@/features/editor/focusCode";
import { goToTerminal } from "@/features/notifications/goToTerminal";
import {
  listTerminals,
  type KnownTerminal,
} from "@/features/sessions/everyTerminal";
import { useUiStore } from "@/features/ui/uiStore";
import { currentPane } from "@/features/workspaces/layout";
import { useWorkspaceStore } from "@/features/workspaces/workspaceStore";
import type {
  ClaudeMatch,
  ClaudeRemark,
  OpenTerminal,
} from "@/lib/tauri/claude";
import { cn } from "@/lib/utils/cn";
import { dropHeldKey } from "@/lib/utils/dropHeldKey";
import { isComposing } from "@/lib/utils/isComposing";
import { detectDesktopPlatform } from "@/platform/detection";
import { ResultRow, type Result } from "./ResultRow";
import { TellPanel, type Agent } from "./TellPanel";
import { describeTerminals, wordsOf } from "./terminals";
import { useWork, type WorkPlace } from "./work";

/** Going through the list quickly does not draw every terminal on the way. */
const PREVIEW_MS = 80;
/** What a follow-up such as "and what is left?" can be about. */
const MAX_REMARKS = 2;

/** The ones that are still open, in the same order. */
function stillOpen<T>(
  found: T[],
  idOf: (item: T) => string,
  tell: (item: T) => Omit<Result, "terminal">,
): Result[] {
  if (found.length === 0) return [];
  const terminals = listTerminals();
  return found.flatMap((item) => {
    const terminal = terminals.find(
      ({ sessionId }) => sessionId === idOf(item),
    );
    return terminal ? [{ terminal, ...tell(item) }] : [];
  });
}

/**
 * The Claude in each of these terminals, if it is still the one that was asked
 * about and something can be written to it.
 */
async function claudesIn(
  matches: ClaudeMatch[],
  asked: OpenTerminal[],
): Promise<Record<string, Agent["claude"]>> {
  const found = matches.map(async ({ id }) => {
    const before = asked.find((terminal) => terminal.id === id)?.claudeId;
    if (!before) return [id, null] as const;
    // It can have been closed since.
    const look = await getClaudeApi()
      .look(id)
      .catch(() => null);
    const isSame = look?.claude === before && look.canType;
    const process = isSame ? look.process : null;
    return [id, process === null ? null : { id: before, process }] as const;
  });
  return Object.fromEntries(await Promise.all(found));
}

const resultsOf = (answer: Answer) =>
  stillOpen(
    answer.state === "found" ? answer.matches : [],
    ({ id }) => id,
    ({ why }) => ({ why }),
  );
const resultsAt = (places: WorkPlace[] | null) =>
  stillOpen(
    places ?? [],
    ({ sessionId }) => sessionId,
    ({ evidence, said }) => ({ evidence, said }),
  );

/** On Windows it is not certain yet who gets what is written. */
const textsKey = () =>
  detectDesktopPlatform() === "windows"
    ? "terminalFinder.withoutTelling"
    : "terminalFinder";

/**
 * Asks Claude which terminal is meant and goes there, or how the work goes, or
 * whom the user wants to tell what.
 */
export function TerminalFinder() {
  const { t } = useTranslation();
  const open = useUiStore((s) => s.finderOpen);
  const previewed = useUiStore((s) => s.previewed);
  const setOpen = useUiStore((s) => s.setFinderOpen);
  const setPreviewed = useUiStore((s) => s.setPreviewed);
  /** The list leaves the terminals in sight. */
  const [hasList, setHasList] = useState(false);

  const close = () => {
    setPreviewed(null);
    setOpen(false);
    // The terminal in sight takes the keyboard as soon as this is closed.
    if (hadKeyboard()) window.setTimeout(focusAgain);
  };

  const choose = ({ sessionId, title }: KnownTerminal) => {
    // It still stands there a moment after it was closed.
    const { finderOpen, jira } = useUiStore.getState();
    if (!finderOpen) return;
    const { activeWorkspaceId } = useWorkspaceStore.getState();
    const here = activeWorkspaceId && currentPane(activeWorkspaceId);
    // Behind Jira, it only comes in sight now.
    if (here === sessionId && !jira) {
      toast.info(t("terminalFinder.alreadyHere", { name: title }));
    }
    dropHeldKey({ key: "Enter", code: "" });
    // At once, or the one before it would get the keyboard until then.
    goToTerminal(sessionId);
    setOpen(false);
  };

  const done = () => {
    dropHeldKey({ key: "Enter", code: "" });
    if (useUiStore.getState().finderOpen) close();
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
          // It would stop what the agent in the terminal does.
          else dropHeldKey(event);
        }}
        onMouseDown={(event) => {
          // The keyboard stays in the field.
          const isField =
            event.target instanceof HTMLInputElement ||
            event.target instanceof HTMLTextAreaElement;
          if (!isField) event.preventDefault();
        }}
      >
        <DialogHeader className="sr-only">
          <DialogTitle>{t(`${textsKey()}.title`)}</DialogTitle>
          <DialogDescription>{t(`${textsKey()}.description`)}</DialogDescription>
        </DialogHeader>
        <FinderPanel onChoose={choose} onDone={done} onList={setHasList} />
      </DialogContent>
    </Dialog>
  );
}

function FinderPanel({
  onChoose,
  onDone,
  onList,
}: {
  onChoose: (terminal: KnownTerminal) => void;
  onDone: () => void;
  onList: (hasList: boolean) => void;
}) {
  const { t } = useTranslation();
  const listId = useId();
  const [text, setText] = useState("");
  const [activeId, setActiveId] = useState<string | null>(null);
  const [asked, setAsked] = useState(0);
  /** The last question that went to Claude, also if it was stopped. */
  const [sent, setSent] = useState<string | null>(null);
  /** A single one is gone to at once, without a list. */
  const [isList, setIsList] = useState(false);
  const [remarks, setRemarks] = useState<ClaudeRemark[]>([]);
  /** Stays in sight while the user writes what comes next. */
  const [told, setTold] = useState<string | null>(null);
  /** Where something is to be passed on. */
  const [claudes, setClaudes] = useState<Record<string, Agent["claude"]>>({});
  const [toldTo, setToldTo] = useState<string | null>(null);
  const field = useRef<HTMLInputElement>(null);
  const isPointed = useRef(false);
  const { answer, ask, cancel, reset } = useClaudeQuestion();
  const open = useUiStore((s) => s.finderOpen);
  const setPreviewed = useUiStore((s) => s.setPreviewed);
  // Terminals can be closed and moved while the list stands.
  useWorkspaceStore((s) => s.workspaces);
  const { work, places } = useWork(text);
  const isAsking = answer.state === "asking";
  const isFound = answer.state === "found";
  const fromClaude = isFound ? resultsOf(answer) : [];
  const isClaudes = fromClaude.length > 0;
  const results = isClaudes ? fromClaude : resultsAt(places);
  const tell = isFound && isClaudes ? answer.tell : null;
  const hasList =
    (isList || !isClaudes) && results.length > 0 && tell === null;
  // Without a choice of the user, Enter asks Claude about the work.
  const first = isClaudes ? 0 : -1;
  const active = Math.max(
    first,
    results.findIndex(({ terminal }) => terminal.sessionId === activeId),
  );
  const picked = hasList ? (results[active]?.terminal.sessionId ?? null) : null;
  const shown = tell ? toldTo : picked;
  const isBeside = hasList || tell !== null;

  useEffect(() => {
    onList(isBeside);
    return () => onList(false);
  }, [isBeside, onList]);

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
    setSent(request);
    let there: typeof claudes = {};
    const next = await ask(async (number) => {
      const terminals = await describeTerminals(words);
      const found = await getClaudeApi().findTerminals(
        number,
        request,
        remarks,
        words,
        terminals,
      );
      if (found.state === "found" && found.tell) {
        // From here on, it goes only to the ones that the user sees.
        there = await claudesIn(found.matches, terminals);
      }
      return found;
    });
    // Another question may have its answer already.
    if (!next) return;
    setClaudes(there);
    const found = resultsOf(next);
    const isAnswer = next.state === "found" && next.isAnswer;
    setActiveId(found[0]?.terminal.sessionId ?? null);
    setIsList(isAnswer || found.length > 1);
    if (next.state === "found") {
      const { reply } = next;
      setTold(isAnswer ? reply : null);
      if (reply) {
        setRemarks((before) =>
          [...before, { request, reply }].slice(-MAX_REMARKS),
        );
      }
    }
    // The next question takes the place of this one.
    if (isAnswer) field.current?.select();
    else if (next.state === "found" && next.tell !== null) return;
    else if (found.length === 1) onChoose(found[0]!.terminal);
  };

  const move = (to: number) => {
    // Who goes through the list does not want to be taken elsewhere.
    cancel();
    isPointed.current = false;
    const next = Math.max(first, Math.min(to, results.length - 1));
    setActiveId(results[next]?.terminal.sessionId ?? null);
    document
      .getElementById(`${listId}-${next}`)
      ?.scrollIntoView?.({ block: "nearest" });
  };

  const point = ({ nativeEvent }: MouseEvent, sessionId: string) => {
    // WebKit also reports a move when the list moves under a resting mouse.
    if (nativeEvent.movementX === 0 && nativeEvent.movementY === 0) return;
    if (isAsking) return;
    isPointed.current = true;
    setActiveId(sessionId);
  };

  return (
    <>
      <div className="flex h-14 items-center gap-2.5 px-4">
        {isAsking ? (
          <Spinner />
        ) : (
          <MagnifyingGlassIcon aria-hidden className="size-4 shrink-0 text-primary" />
        )}
        <Input
          ref={field}
          autoFocus
          role="combobox"
          aria-expanded={hasList}
          aria-controls={listId}
          aria-activedescendant={picked ? `${listId}-${active}` : undefined}
          name="terminal-finder"
          autoComplete="off"
          spellCheck={false}
          aria-label={t(`${textsKey()}.title`)}
          placeholder={t(`${textsKey()}.placeholder`)}
          className="h-12 border-0 bg-transparent px-0 text-sm shadow-none hover:border-0 focus-visible:border-0 focus-visible:bg-transparent focus-visible:shadow-none focus-visible:ring-0"
          value={text}
          onChange={(event) => {
            reset();
            setActiveId(null);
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
              const result = hasList ? results[active] : undefined;
              if (result) onChoose(result.terminal);
              else void submit();
            }
          }}
        />
        <kbd className="rounded-md border border-border bg-muted px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">
          esc
        </kbd>
      </div>
      {tell === null ? (
        <>
          {told ? (
            <p
              data-testid="finder-answer"
              aria-live="polite"
              className={cn(
                "max-h-[30dvh] overflow-auto border-t border-border/80 px-4 py-3 text-[13px] leading-5 text-pretty",
                isFound ? "text-foreground" : "text-muted-foreground",
              )}
            >
              {told}
            </p>
          ) : null}
          {hasList ? (
            <div
              id={listId}
              role="listbox"
              aria-label={t("terminalFinder.results")}
              className="max-h-[min(22rem,40dvh)] overflow-auto border-t border-border/80 p-2"
              onMouseLeave={() => {
                // It was only in the way; Enter asks Claude again.
                if (!isClaudes && isPointed.current) setActiveId(null);
              }}
            >
              {results.map((result, index) => (
                <ResultRow
                  key={result.terminal.sessionId}
                  id={`${listId}-${index}`}
                  result={result}
                  selected={index === active}
                  tellsState={!isClaudes || (isFound && answer.isAnswer)}
                  onPoint={(event) => point(event, result.terminal.sessionId)}
                  onChoose={() => onChoose(result.terminal)}
                />
              ))}
            </div>
          ) : null}
          <div className="flex min-h-9 items-center justify-between gap-3 border-t border-border/80 bg-chrome px-4 py-2 text-[11px] leading-4 text-muted-foreground">
            <span aria-live="polite" className="min-w-0 text-pretty">
              {answer.state === "none" && work && places ? (
                t(
                  text.trim() === sent
                    ? "terminalFinder.work.sent"
                    : results.length > 0
                      ? "terminalFinder.work.found"
                      : "terminalFinder.work.nowhere",
                  { work },
                )
              ) : (
                <Status answer={answer} asked={asked} found={fromClaude.length} />
              )}
            </span>
            <span className="flex shrink-0 items-center gap-2 text-[10px]">
              {hasList ? <span>{t("commandPalette.navigate")}</span> : null}
              <span className="flex items-center gap-1">
                <ArrowElbowDownLeftIcon aria-hidden className="size-3" />
                {t(picked ? "terminalFinder.open" : "terminalFinder.ask")}
              </span>
            </span>
          </div>
        </>
      ) : (
        <TellPanel
          agents={fromClaude.map(({ terminal, why }) => ({
            terminal,
            why: why ?? null,
            claude: claudes[terminal.sessionId] ?? null,
          }))}
          message={tell}
          onPick={setToldTo}
          onDone={onDone}
          onOpen={onChoose}
        />
      )}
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
      if (answer.isAnswer) return t("terminalFinder.followUp");
      if (answer.reply) return answer.reply;
      if (found === 0) return t("terminalFinder.nothing");
      return found > 1 ? t("terminalFinder.several") : null;
    default:
      return failureOf(answer, t);
  }
}
