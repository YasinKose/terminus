import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
} from "react";
import { useTranslation } from "react-i18next";
import { ArrowElbowDownLeftIcon } from "@/components/icons";
import { Spinner } from "@/components/Spinner";
import { Button } from "@/components/ui/button";
import { useClaudeQuestion, type Answer } from "@/features/claude/question";
import { getClaudeApi } from "@/features/claude/resume";
import { useAttentionStore } from "@/features/notifications/attention";
import { useElapsed } from "@/features/sessions/Since";
import { StateMark } from "@/features/sessions/StateMark";
import { useWorkState } from "@/features/sessions/useWorkState";
import { useUiStore } from "@/features/ui/uiStore";
import type { ClaudeAsks } from "@/lib/tauri/claude";
import { cn } from "@/lib/utils/cn";
import { isComposing } from "@/lib/utils/isComposing";
import { AgentText } from "./AgentText";
import { answerOf, choose, NEW_DRAFT, ownNumber, type Draft } from "./answers";
import { AnswerFields, OwnAnswer } from "./AnswerFields";
import { canAnswer, passAnswers, passMessage } from "./pass";
import type { OpenQuestion } from "./questionQueue";
import { useMeantKeys } from "./useMeantKeys";
import { isInTerminal, usePassing } from "./usePassing";

/** Text alone: the user answers in their own words. */
const NO_OPTIONS = { options: [], multiSelect: false };

/** What the button on the right does, and Enter. */
type Main = "answer" | "nextPart" | "open" | "next" | "close";

const isShown = () => useUiStore.getState().questions !== null;

/** Where the user is with each question, also while they look at another. */
export type Begun = Map<string, { at: number; drafts: Draft[] }>;

/** One agent and what it asks, until the user has dealt with it. */
export function QuestionCard({
  question: { key, terminal, look, asks },
  begun,
  isGone,
  hasOther,
  before,
  total,
  onAnswered,
  onNext,
  onOpen,
}: {
  question: OpenQuestion;
  begun: Begun;
  isGone: boolean;
  hasOther: boolean;
  before: number;
  total: number;
  onAnswered: () => void;
  onNext: () => void;
  onOpen: () => void;
}) {
  const { t, i18n } = useTranslation();
  const parts = asks.kind === "questions" ? asks.questions : [NO_OPTIONS];
  const id = useId();
  const [at, setAt] = useState(() => begun.get(key)?.at ?? 0);
  const [drafts, setDrafts] = useState<Draft[]>(
    () => begun.get(key)?.drafts ?? parts.map(() => NEW_DRAFT),
  );
  useEffect(() => void begun.set(key, { at, drafts }), [at, begun, drafts, key]);
  const part = parts[at]!;
  const draft = drafts[at]!;
  const given = answerOf(part, draft);
  const isLast = at === parts.length - 1;
  const { isPassing, problem, pass, forget } = usePassing(isShown);
  const { answer: explained, ask, reset: forgetExplained } = useClaudeQuestion();
  // It was about the part that the user saw.
  useEffect(() => forgetExplained, [at, forgetExplained]);

  // What came of it can only be seen, and put right, in its terminal.
  const isThere = isInTerminal(problem);
  const isOver = isGone && !isPassing && !isThere;
  const takesAnswer =
    asks.kind === "questions"
      ? canAnswer(look, asks)
      : // Else nobody could tell whether it still is the same text.
        asks.kind === "text" && look.canType && look.since !== null;
  const isOpen = takesAnswer && !isOver && !isThere;
  const left = isOpen
    ? []
    : drafts.flatMap(({ own }) => (own.trim() ? [own.trim()] : []));
  let main: Main = "open";
  if (isOver) main = hasOther ? "next" : "close";
  else if (isOpen) main = isLast ? "answer" : "nextPart";

  const root = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  const isMeant = useMeantKeys([key, at, main].join(" "));

  const focusAt = (cursor: number) => {
    const place = cursor === ownNumber(part) ? field.current : list.current;
    (place ?? root.current)?.focus();
  };
  // Only then: what it asks is looked at again and again. In a part to which the
  // user has come back, they are where they were.
  useLayoutEffect(() => {
    if (isOpen) focusAt(draft.cursor);
    else root.current?.focus();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, at]);

  const canChange = isOpen && !isPassing;
  const change = (update: (draft: Draft) => Draft) => {
    if (!canChange) return;
    forget();
    setDrafts((all) =>
      all.map((other, index) => (index === at ? update(other) : other)),
    );
  };
  const pick = (number: number) => {
    if (!canChange) return;
    change((now) => choose(part, now, number));
    focusAt(number);
  };
  const moveTo = (number: number) => {
    if (!canChange) return;
    const cursor = Math.max(1, Math.min(number, ownNumber(part)));
    change((now) => ({ ...now, cursor }));
    focusAt(cursor);
  };

  const send = async () => {
    const answers = parts.map((other, index) =>
      answerOf(other, drafts[index]!),
    );
    const missing = answers.indexOf(null);
    if (missing >= 0) {
      setAt(missing);
      return;
    }
    const all = answers.flatMap((answer) => answer ?? []);
    const { sessionId } = terminal;
    const { claude, process, since } = look;
    const isDone = await pass(terminal, () =>
      asks.kind === "questions"
        ? passAnswers(sessionId, claude, asks, all)
        : passMessage(sessionId, all[0]!.own ?? "", { claude, process, since }),
    );
    if (isDone) onAnswered();
  };
  const doMain = () => {
    // It still stands there a moment after it was closed.
    if (isPassing || !isShown()) return;
    if (main === "answer") void send();
    else if (main === "nextPart") {
      if (given) setAt(at + 1);
    } else if (main === "open") onOpen();
    else onNext();
  };

  const explain = () => {
    focusAt(draft.cursor);
    const language = i18n.language.startsWith("tr") ? "tr" : "en";
    const shown =
      asks.kind === "questions" && isOpen
        ? { ...asks, questions: [asks.questions[at]!] }
        : asks;
    void ask((number) => getClaudeApi().explain(number, shown, language));
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (isComposing(event.nativeEvent)) return;
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    const isInField = event.target === field.current;
    if (event.key === "Enter") {
      if (isInField && event.shiftKey) return;
      // A button does its own work, but only once.
      const isButton = event.target instanceof HTMLButtonElement;
      if (isButton && !event.repeat) return;
      event.preventDefault();
      if (isMeant(event)) doMain();
      return;
    }
    if (!isOpen || event.target instanceof HTMLButtonElement) return;
    if (part.options.length === 0) return;
    if (isInField) {
      const { selectionEnd } = event.target as HTMLTextAreaElement;
      if (event.key !== "ArrowUp" || selectionEnd > 0) return;
      event.preventDefault();
      moveTo(part.options.length);
      return;
    }
    const digit = /^[1-9]$/.test(event.key) ? Number(event.key) : 0;
    if (event.key === "ArrowDown") moveTo(draft.cursor + 1);
    else if (event.key === "ArrowUp") moveTo(draft.cursor - 1);
    else if (digit === ownNumber(part)) moveTo(digit);
    else if (digit > 0 && digit < ownNumber(part)) {
      if (!event.repeat) pick(digit);
    } else if (event.key === " " && draft.cursor < ownNumber(part)) {
      if (!event.repeat) pick(draft.cursor);
    } else return;
    event.preventDefault();
  };
  // What is being written goes on after a click on a button.
  const keepFocus = (event: MouseEvent) => event.preventDefault();

  return (
    <div
      ref={root}
      tabIndex={-1}
      onKeyDown={onKeyDown}
      className="flex min-h-0 flex-col outline-none"
    >
      <Head
        terminal={terminal}
        since={look.since}
        at={total > 1 ? before + at + 1 : null}
        total={total}
      />
      <div className="flex min-h-0 flex-1 flex-col gap-3.5 overflow-y-auto overscroll-contain px-4 py-4">
        <Asked id={id} asks={asks} at={isOpen ? at : null} />
        <Explained answer={explained} />
        {left.length > 0 ? <Left texts={left} /> : null}
        {isOpen && asks.kind === "questions" ? (
          <AnswerFields
            key={at}
            asked={asks.questions[at]!}
            askedId={id}
            draft={draft}
            isReadOnly={isPassing}
            list={list}
            field={field}
            onPick={pick}
            onChange={change}
          />
        ) : null}
        {isOpen && asks.kind === "text" ? (
          <OwnAnswer
            askedId={id}
            draft={draft}
            number={null}
            cursor={ownNumber(part)}
            isActive
            isReadOnly={isPassing}
            field={field}
            onChange={change}
          />
        ) : null}
      </div>
      {isOver || problem || !takesAnswer ? (
        <p
          role="status"
          className={cn(
            "border-t border-border/80 px-4 py-2 text-xs text-pretty",
            isOver || problem ? "text-status-warning" : "text-muted-foreground",
          )}
        >
          {isOver
            ? t("agents.gone")
            : problem
              ? t(`agents.passed.${problem}`)
              : t("agents.onlyThere")}
        </p>
      ) : null}
      <div className="flex shrink-0 flex-wrap items-center gap-2 border-t border-border/80 bg-chrome px-4 py-2.5">
        {canExplain(asks) && explained.state !== "found" && !isOver ? (
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={explained.state === "asking"}
            title={t("agents.explainHint")}
            onMouseDown={keepFocus}
            onClick={explain}
          >
            {t("agents.explain")}
          </Button>
        ) : null}
        {main === "open" ? null : (
          <Button type="button" size="sm" variant="outline" onClick={onOpen}>
            {t("terminalFinder.open")}
          </Button>
        )}
        {hasOther && main !== "next" ? (
          <Button
            type="button"
            size="sm"
            variant="ghost"
            disabled={isPassing}
            onClick={onNext}
          >
            {t("agents.later")}
          </Button>
        ) : null}
        <span className="flex-1" />
        {at > 0 && isOpen ? (
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={isPassing}
            onClick={() => setAt(at - 1)}
          >
            {t("agents.back")}
          </Button>
        ) : null}
        <Button
          type="button"
          size="sm"
          disabled={isPassing || (isOpen && !given)}
          onMouseDown={keepFocus}
          onClick={() => {
            // The second click of two would be for what came in its place.
            if (isMeant({ repeat: false })) doMain();
          }}
        >
          {main === "open"
            ? t("terminalFinder.open")
            : main === "close"
              ? t("common.actions.close")
              : t(`agents.${main}`)}
          {isPassing ? (
            <Spinner />
          ) : (
            <ArrowElbowDownLeftIcon aria-hidden className="size-3.5" />
          )}
        </Button>
      </div>
    </div>
  );
}

/** Nobody can explain a permission without knowing what it is for. */
const canExplain = (asks: ClaudeAsks) =>
  asks.kind === "permission" ? asks.tool !== null : asks.kind !== "dialog";

function Head({
  terminal: { sessionId, title, project },
  since,
  at,
  total,
}: {
  terminal: OpenQuestion["terminal"];
  since: number | null;
  at: number | null;
  total: number;
}) {
  const { t } = useTranslation();
  const { state } = useWorkState(sessionId);
  const waitsSince = useAttentionStore((s) => s.since[sessionId]) ?? since;
  return (
    <div className="flex min-h-12 shrink-0 items-center gap-2.5 border-b border-border/80 px-4 py-2 text-xs">
      <StateMark state={state} className="shrink-0" />
      <span className="min-w-0 truncate text-[13px] font-semibold" translate="no">
        {title}
      </span>
      <span className="min-w-0 flex-1 truncate text-muted-foreground">
        {project ? <span translate="no">{project.displayName}</span> : null}
        {project && waitsSince !== null ? " · " : null}
        {waitsSince === null ? null : <Waits since={waitsSince} />}
      </span>
      {at === null ? null : (
        <span className="shrink-0 text-muted-foreground tabular-nums">
          {t("agents.position", { at, total })}
        </span>
      )}
      <kbd className="rounded-md border border-border bg-muted px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">
        esc
      </kbd>
    </div>
  );
}

function Waits({ since }: { since: number }) {
  const { t } = useTranslation();
  const [count, unit] = useElapsed(since);
  return count === 0 ? t("agents.waits.now") : t(`agents.waits.${unit}`, { count });
}

/** What it asks; one part of it where the user answers here, or all of it. */
function Asked({
  id,
  asks,
  at,
}: {
  /** Of the part that is answered here. */
  id: string;
  asks: ClaudeAsks;
  at: number | null;
}) {
  const { t } = useTranslation();
  switch (asks.kind) {
    case "questions": {
      const shown = at === null ? asks.questions : [asks.questions[at]!];
      return (
        <>
          <Before text={asks.before} />
          {shown.map(({ question, options }, index) => (
            <div key={index}>
              <h3
                id={at === null ? undefined : id}
                className="text-[15px] leading-5 font-semibold text-pretty"
              >
                <AgentText text={question} />
              </h3>
              {at === null ? (
                <ul className="mt-2 space-y-1.5 text-[13px] leading-5">
                  {options.map(({ label, description }, option) => (
                    <li key={option}>
                      <AgentText text={label} className="font-medium" />
                      {description ? (
                        <AgentText
                          text={description}
                          className="block text-xs text-muted-foreground"
                        />
                      ) : null}
                    </li>
                  ))}
                </ul>
              ) : null}
            </div>
          ))}
        </>
      );
    }
    case "permission":
      return (
        <>
          <Before text={asks.before} />
          <h3 className="text-[15px] leading-5 font-semibold text-pretty">
            {asks.tool
              ? t("agents.wantsTool", { tool: asks.tool })
              : t("agents.wantsPermission")}
          </h3>
          {asks.detail ? (
            <pre className="max-h-[30dvh] shrink-0 overflow-auto rounded-lg border border-border bg-chrome px-3 py-2.5 font-mono text-xs break-words whitespace-pre-wrap">
              {asks.detail}
            </pre>
          ) : null}
        </>
      );
    case "dialog":
      return <p className="text-[13px] leading-5">{t("agents.dialog")}</p>;
    case "text":
      return <Told id={id} text={asks.text} />;
  }
}

function Before({ text }: { text: string | null }) {
  return text ? (
    <p className="max-h-[25dvh] shrink-0 overflow-auto text-[13px] leading-5 text-pretty text-muted-foreground">
      <AgentText text={text} />
    </p>
  ) : null;
}

/** The last thing that it wrote; what it asks mostly stands at the end. */
function Told({ id, text }: { id: string; text: string }) {
  const { t } = useTranslation();
  const element = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const { current } = element;
    if (current) current.scrollTop = current.scrollHeight;
  }, [text]);
  return (
    <div
      ref={element}
      id={id}
      role="region"
      tabIndex={0}
      aria-label={t("agents.told")}
      className="max-h-[45dvh] min-h-16 shrink overflow-auto rounded-md text-[13px] leading-5 outline-none focus-visible:ring-2 focus-visible:ring-ring/35"
    >
      <AgentText text={text} />
    </div>
  );
}

/** What the user wrote where it can no longer be sent, so that it is not lost. */
function Left({ texts }: { texts: string[] }) {
  const { t } = useTranslation();
  return (
    <div className="shrink-0 text-[13px] leading-5">
      <div className="mb-1 text-[11px] text-muted-foreground">
        {t("agents.left")}
      </div>
      {texts.map((text, index) => (
        <p
          key={index}
          className="max-h-[25dvh] overflow-auto break-words whitespace-pre-wrap select-text"
        >
          {text}
        </p>
      ))}
    </div>
  );
}

function Explained({ answer }: { answer: Answer }) {
  const { t } = useTranslation();
  if (answer.state === "none") return null;
  return (
    <div
      aria-live="polite"
      className="shrink-0 rounded-lg border border-border bg-chrome px-3.5 py-3 text-[13px] leading-5"
    >
      {answer.state === "asking" ? (
        <span className="flex items-center gap-2 text-muted-foreground">
          <Spinner />
          {t("agents.explaining")}
        </span>
      ) : answer.state === "found" ? (
        <>
          <div className="mb-1 text-[11px] text-muted-foreground">
            {t("agents.explained")}
          </div>
          <AgentText text={answer.reply ?? t("agents.notExplained")} />
        </>
      ) : (
        <span className="text-status-warning">
          {answer.state === "failed"
            ? t("claude.search.failed", { said: answer.said })
            : t(`claude.search.${answer.state}`)}
        </span>
      )}
    </div>
  );
}
