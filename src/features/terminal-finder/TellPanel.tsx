import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
} from "react";
import { useTranslation } from "react-i18next";
import { ArrowElbowDownLeftIcon } from "@/components/icons";
import { Spinner } from "@/components/Spinner";
import { Button } from "@/components/ui/button";
import { passMessage } from "@/features/agents/pass";
import { useMeantKeys } from "@/features/agents/useMeantKeys";
import { usePassing } from "@/features/agents/usePassing";
import { runsClaude } from "@/features/claude/resume";
import type { KnownTerminal } from "@/features/sessions/everyTerminal";
import { StateMark } from "@/features/sessions/StateMark";
import { useWorkState } from "@/features/sessions/useWorkState";
import type { ClaudeTell } from "@/lib/tauri/claude";
import { useTerminalStore } from "@/features/terminal/terminalStore";
import { useUiStore } from "@/features/ui/uiStore";
import { cn } from "@/lib/utils/cn";
import { isComposing } from "@/lib/utils/isComposing";

export type Agent = {
  terminal: KnownTerminal;
  /** What tells it from the others, in the words of the Claude that found it. */
  why: string | null;
  /** The session there and its program, or null when nothing can be written. */
  claude: { id: string; process: string } | null;
};

const isShown = () => useUiStore.getState().finderOpen;

/** Shows whom Claude means and what the agent will read, before it goes. */
export function TellPanel({
  agents,
  message,
  onPick,
  onDone,
  onOpen,
}: {
  agents: Agent[];
  message: ClaudeTell;
  /** The one that is shown behind the panel. */
  onPick: (sessionId: string | null) => void;
  onDone: () => void;
  onOpen: (terminal: KnownTerminal) => void;
}) {
  const { t } = useTranslation();
  const id = useId();
  const [text, setText] = useState(message.text);
  // Which of several is meant is for the user to say, also when the others are
  // closed since.
  const [isOnly] = useState(agents.length === 1);
  const [pickedId, setPickedId] = useState(
    isOnly ? agents[0]!.terminal.sessionId : null,
  );
  const picked = agents.findIndex(
    ({ terminal }) => terminal.sessionId === pickedId,
  );
  const agent = agents[picked];
  const canPass = useCanPass(agent);
  const list = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  const { isPassing, problem, pass, forget } = usePassing(isShown);
  const isMeant = useMeantKeys(problem ?? "");

  useEffect(() => {
    onPick(pickedId);
    return () => onPick(null);
  }, [onPick, pickedId]);

  useLayoutEffect(() => {
    if (!isOnly) {
      list.current?.focus();
      return;
    }
    const { current } = field;
    current?.focus();
    current?.setSelectionRange(current.value.length, current.value.length);
  }, [isOnly]);

  const send = async () => {
    if (!agent?.claude || !canPass || !text.trim()) return;
    const { terminal, claude } = agent;
    const isDone = await pass(terminal, () =>
      passMessage(terminal.sessionId, text, {
        claude: claude.id,
        process: claude.process,
        since: null,
      }),
    );
    if (isDone) onDone();
  };

  const pick = (index: number) => {
    // What comes of it is about the one that it went to.
    if (isPassing) return;
    forget();
    setPickedId(agents[index]!.terminal.sessionId);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (isComposing(event.nativeEvent)) return;
    const isInList = event.target === list.current;
    if (isInList && !isOnly && ["ArrowDown", "ArrowUp"].includes(event.key)) {
      event.preventDefault();
      const next = picked + (event.key === "ArrowDown" ? 1 : -1);
      pick(Math.max(0, Math.min(next, agents.length - 1)));
    } else if (
      event.key === "Enter" &&
      !event.shiftKey &&
      !(event.target instanceof HTMLButtonElement)
    ) {
      event.preventDefault();
      if (!isMeant(event)) return;
      if (problem === "half" && agent) onOpen(agent.terminal);
      else void send();
    }
  };

  return (
    <div onKeyDown={onKeyDown}>
      <div className="flex flex-col gap-3 border-t border-border/80 px-4 py-3.5">
        <div>
          <div id={`${id}-to`} className="mb-1.5 text-[11px] text-muted-foreground">
            {t(isOnly ? "terminalFinder.tell.to" : "terminalFinder.tell.whom")}
          </div>
          <div
            ref={list}
            role="listbox"
            tabIndex={isOnly ? undefined : 0}
            aria-labelledby={`${id}-to`}
            aria-activedescendant={
              picked >= 0 && !isOnly ? `${id}-${picked}` : undefined
            }
            className="flex max-h-[min(14rem,30dvh)] flex-col gap-0.5 overflow-auto rounded-lg outline-none focus-visible:ring-2 focus-visible:ring-ring/35"
          >
            {agents.map(({ terminal, why }, index) => (
              <AgentRow
                key={terminal.sessionId}
                id={`${id}-${index}`}
                terminal={terminal}
                why={isOnly ? null : why}
                selected={index === picked}
                onPick={() => {
                  if (!isOnly) pick(index);
                  field.current?.focus();
                }}
              />
            ))}
          </div>
        </div>
        <div>
          <label
            htmlFor={`${id}-text`}
            className="mb-1.5 block text-[11px] text-muted-foreground"
          >
            {t(
              message.isOwn
                ? "terminalFinder.tell.text"
                : "terminalFinder.tell.notOwn",
            )}
          </label>
          <textarea
            ref={field}
            id={`${id}-text`}
            name="agent-message"
            rows={2}
            spellCheck={false}
            readOnly={isPassing}
            aria-describedby={agent && `${id}-${picked}`}
            value={text}
            onChange={(event) => {
              forget();
              setText(event.target.value);
            }}
            className="field-sizing-content max-h-[30dvh] min-h-14 w-full resize-none rounded-lg border border-input bg-surface-raised px-3 py-2 text-[13px] leading-5 text-foreground outline-none transition-[background-color,border-color,box-shadow] duration-150 focus-visible:border-ring focus-visible:bg-surface focus-visible:shadow-field-focus"
          />
        </div>
      </div>
      <div className="flex min-h-9 items-center gap-2 border-t border-border/80 bg-chrome px-4 py-2 text-[11px] leading-4 text-muted-foreground">
        <span
          aria-live="polite"
          className={cn("min-w-0 flex-1 text-pretty", problem && "text-status-warning")}
        >
          {problem ? (
            t(`agents.passed.${problem}`)
          ) : agent ? (
            <Reading agent={agent} canPass={canPass} />
          ) : (
            t("terminalFinder.tell.pick")
          )}
        </span>
        {problem && agent ? (
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => onOpen(agent.terminal)}
          >
            {t("terminalFinder.open")}
          </Button>
        ) : null}
        {problem === "half" ? null : (
          <Button
            type="button"
            size="sm"
            disabled={!canPass || !text.trim() || isPassing}
            onClick={() => void send()}
          >
            {t("terminalFinder.tell.send")}
            {isPassing ? (
              <Spinner />
            ) : (
              <ArrowElbowDownLeftIcon aria-hidden className="size-3.5" />
            )}
          </Button>
        )}
      </div>
    </div>
  );
}

function AgentRow({
  id,
  terminal: { sessionId, title, place },
  why,
  selected,
  onPick,
}: {
  id: string;
  terminal: KnownTerminal;
  why: string | null;
  selected: boolean;
  onPick: () => void;
}) {
  const { t } = useTranslation();
  const { state } = useWorkState(sessionId);
  const element = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (selected) element.current?.scrollIntoView?.({ block: "nearest" });
  }, [selected]);
  return (
    <div
      ref={element}
      id={id}
      role="option"
      aria-selected={selected}
      onClick={onPick}
      className={cn(
        "flex cursor-pointer items-start gap-2.5 rounded-lg px-2.5 py-2 text-xs",
        selected ? "bg-accent" : "hover:bg-accent/50",
      )}
    >
      <span className="flex h-lh shrink-0 items-center">
        <StateMark state={state} />
      </span>
      <span className="min-w-0 flex-1">
        <span className="flex items-baseline gap-2.5">
          <span className="min-w-0 truncate font-medium text-foreground">
            {title}
          </span>
          <span
            className={cn(
              "shrink-0 text-[11px] text-muted-foreground",
              state === "blocked" && "text-status-warning",
            )}
          >
            {t(`sessions.states.${state}`)}
          </span>
          <span className="ml-auto max-w-1/2 shrink-0 truncate text-[11px] text-muted-foreground">
            {place}
          </span>
        </span>
        {why ? (
          <span className="mt-0.5 block truncate text-[11px] text-muted-foreground">
            {why}
          </span>
        ) : null}
      </span>
    </div>
  );
}

function useCanPass(agent: Agent | undefined): boolean {
  const isThere = useTerminalStore((s) =>
    agent ? runsClaude(s.sessions[agent.terminal.sessionId]) : false,
  );
  return isThere && agent?.claude != null;
}

/** When the agent will read it. */
function Reading({
  agent: { terminal },
  canPass,
}: {
  agent: Agent;
  canPass: boolean;
}) {
  const { t } = useTranslation();
  const { state } = useWorkState(terminal.sessionId);
  if (!canPass) return t("agents.passed.notPossible");
  if (state === "blocked") return t("agents.passed.waiting");
  return t(
    state === "working"
      ? "terminalFinder.tell.working"
      : "terminalFinder.tell.note",
  );
}
