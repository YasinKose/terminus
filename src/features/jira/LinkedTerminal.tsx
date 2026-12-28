import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type Ref,
} from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { getClaudeApi, runsClaude } from "@/features/claude/resume";
import { findTerminal } from "@/features/notifications/findTerminal";
import { goToTerminal } from "@/features/notifications/goToTerminal";
import type { WorkState } from "@/features/sessions/rowState";
import { useSessionMemory } from "@/features/sessions/sessionMemory";
import { sessionTitle } from "@/features/sessions/sessionTitle";
import { Since } from "@/features/sessions/Since";
import { StateMark } from "@/features/sessions/StateMark";
import { useReading, type Reading } from "@/features/sessions/TerminalInfo";
import { useWorkState } from "@/features/sessions/useWorkState";
import { useTerminalStore } from "@/features/terminal/terminalStore";
import { useUiStore } from "@/features/ui/uiStore";
import { useWorkspaceStore } from "@/features/workspaces/workspaceStore";
import type { ClaudeAsks } from "@/lib/tauri/claude";
import { cn } from "@/lib/utils/cn";
import { dropMenuKey } from "@/lib/utils/dropHeldKey";
import { QUIET } from "./FolderChoice";
import { useIsOver } from "./isOver";
import type { JiraStart } from "./jiraStore";
import { useCannotChange } from "./StatusMenu";

/** After that, Claude is likely to wait for the user, as in a new folder. */
export const HINT_AFTER_MS = 8000;

const ACTION = "h-[29px] rounded-[7px] px-[13px] text-[12.5px]!";

const tone = (state: WorkState) =>
  state === "blocked"
    ? "text-status-warning"
    : state === "finished"
      ? "text-status-success"
      : "text-muted-foreground";

function useName(sessionId: string): string {
  const workspaces = useWorkspaceStore((s) => s.workspaces);
  const session = useTerminalStore((s) => s.sessions[sessionId]);
  const memory = useSessionMemory((s) => s.entries[sessionId]);
  const leaf = useMemo(
    () => findTerminal(workspaces, sessionId)?.leaf,
    [workspaces, sessionId],
  );
  return sessionTitle(
    leaf ?? { titleOverride: null, tmuxSession: null },
    session,
    memory,
  );
}

type LinkedTerminalProps = {
  sessionId: string;
  /** In a row or on a card, where all of it is one button. */
  compact: boolean;
  /** In a list, whether Tab goes to it. */
  isStop?: boolean;
  /** Not for an issue that cannot be given to Claude. */
  onGiveAgain?: () => void;
  onChangeStatus?: () => void;
};

/** The terminal that works on an issue, how it goes there, and what comes next. */
export function LinkedTerminal(props: LinkedTerminalProps) {
  const { sessionId, compact, isStop } = props;
  const { t } = useTranslation();
  const name = useName(sessionId);
  const { state, since, question } = useWorkState(sessionId);
  const isRunning = useTerminalStore((s) => runsClaude(s.sessions[sessionId]));
  // What a shell shows by itself says nothing about the work.
  const isShellOnly =
    !isRunning && ["active", "unread", "quiet"].includes(state);
  const label = t(
    isShellOnly ? "jira.work.noClaude" : `sessions.states.${state}`,
  );
  if (compact) {
    return (
      <TerminalLink
        sessionId={sessionId}
        state={state}
        name={name}
        label={label}
        isStop={isStop}
      />
    );
  }
  return (
    <Detail
      {...props}
      name={name}
      state={state}
      label={label}
      since={since}
      question={question ?? null}
      isRunning={isRunning}
    />
  );
}

/** Claude is just being started for an issue, which can take minutes. */
export function StartingTerminal({
  start: { terminal, since },
  compact,
  isStop,
  onGiveUp,
}: {
  start: JiraStart;
  compact: boolean;
  isStop?: boolean;
  /** The user does not want to wait for it any more. */
  onGiveUp?: () => void;
}) {
  const { t } = useTranslation();
  const isLong = useIsLong(since, !compact);
  if (compact) {
    return (
      <TerminalLink
        sessionId={terminal}
        state="working"
        name={t("jira.work.starting")}
        isStop={isStop}
      />
    );
  }
  return (
    <Frame
      state="working"
      name={t("jira.work.starting")}
      text={
        <p role="status">
          {t("jira.work.startingText")}
          {isLong ? (
            <span className="block text-status-warning">
              {t("jira.work.mayAsk")}
            </span>
          ) : null}
        </p>
      }
    >
      <GoButton sessionId={terminal} variant={isLong ? "default" : "outline"} />
      <Button
        type="button"
        size="sm"
        variant="outline"
        className={ACTION}
        disabled={terminal === null}
        aria-description={t("jira.work.goesOn")}
        title={t("jira.work.goesOn")}
        onClick={onGiveUp}
      >
        {t("jira.work.stopWaiting")}
      </Button>
    </Frame>
  );
}

function useIsLong(since: number, isWanted: boolean): boolean {
  const [passed, setPassed] = useState<number | null>(null);
  useEffect(() => {
    if (!isWanted) return;
    const left = Math.max(0, since + HINT_AFTER_MS - Date.now());
    const timer = setTimeout(() => setPassed(since), left);
    return () => clearTimeout(timer);
  }, [since, isWanted]);
  return passed === since;
}

function TerminalLink({
  sessionId,
  state,
  name,
  label,
  isStop = true,
}: {
  /** Null while it is still being opened. */
  sessionId: string | null;
  state: WorkState;
  name: string;
  /** How it goes there, unless the name says it. */
  label?: string;
  isStop?: boolean;
}) {
  const { t } = useTranslation();
  const whole = label
    ? t("jira.work.goNamed", { name, state: label })
    : `${name}. ${t("jira.work.go")}`;
  return (
    <button
      type="button"
      tabIndex={isStop ? 0 : -1}
      aria-label={whole}
      title={whole}
      disabled={sessionId === null}
      className="flex size-full min-w-0 items-center gap-2 rounded-[inherit] px-2 text-left text-[12.5px]! whitespace-nowrap outline-none transition-colors duration-150 hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring/70 @max-[560px]/issues:justify-center @max-[560px]/issues:px-0"
      // Held down, it would go on in the terminal.
      onKeyDown={dropMenuKey}
      onClick={() => {
        if (sessionId) goToTerminal(sessionId);
      }}
    >
      <StateMark state={state} />
      <span className="min-w-0 flex-1 truncate @max-[560px]/issues:hidden">
        {name}
      </span>
      {label ? (
        <span
          className={cn(
            "shrink-0 @max-[1000px]/issues:hidden @max-[250px]/card:hidden",
            tone(state),
          )}
        >
          {label}
        </span>
      ) : null}
    </button>
  );
}

/** What there is to do: answer, wait, look at the result, or begin again. */
type Kind = "asks" | "works" | "done" | "over";

function kindOf(state: WorkState, isOver: boolean): Kind {
  if (isOver) return "over";
  if (state === "blocked") return "asks";
  return state === "finished" || state === "idle" ? "done" : "works";
}

function Detail({
  sessionId,
  name,
  state,
  label,
  since,
  question,
  isRunning,
  onGiveAgain,
  onChangeStatus,
}: LinkedTerminalProps & {
  name: string;
  state: WorkState;
  label: string;
  since: number | undefined;
  question: string | null;
  /** Claude runs there. */
  isRunning: boolean;
}) {
  const { t } = useTranslation();
  const frame = useRef<HTMLElement>(null);
  const reading = useReading(sessionId, isRunning, frame);
  const isResumable = useSessionMemory((s) =>
    Boolean(s.entries[sessionId]?.claude),
  );
  const isOver = useIsOver(sessionId);
  const cannotChange = useCannotChange();
  const kind = kindOf(state, isOver);
  const looked = useAsked(sessionId, kind === "asks" && !question, since);
  const asked = kind === "asks" ? (question ?? looked) : null;

  const unlink = (button: HTMLElement) => {
    const text = button
      .closest("[data-jira-detail]")
      ?.querySelector<HTMLElement>("[role=group]");
    useSessionMemory.getState().remember(sessionId, { jira: undefined });
    // The button is about to go.
    text?.focus({ preventScroll: true });
  };

  return (
    <Frame
      ref={frame}
      state={state}
      name={name}
      label={
        <span className={cn("shrink-0", tone(state))}>
          {label}
          {since === undefined ? null : (
            <>
              {" · "}
              <Since at={since} />
            </>
          )}
        </span>
      }
      text={
        asked ? (
          <p className="text-foreground">{asked}</p>
        ) : isRunning ? (
          <Told reading={reading} />
        ) : (
          <p>
            {t("jira.work.ended")}
            {isResumable ? ` ${t("jira.work.resumable")}` : null}
          </p>
        )
      }
    >
      {kind === "asks" ? (
        <Button
          type="button"
          size="sm"
          className={ACTION}
          onKeyDown={dropMenuKey}
          onClick={() => useUiStore.getState().openQuestions(sessionId)}
        >
          {t("jira.work.answer")}
        </Button>
      ) : null}
      <GoButton
        sessionId={sessionId}
        variant={
          kind === "asks" ? "ghost" : kind === "done" ? "default" : "outline"
        }
      />
      {kind === "done" && onChangeStatus ? (
        <Button
          type="button"
          size="sm"
          variant="outline"
          className={cn(ACTION, "aria-disabled:opacity-50")}
          aria-disabled={cannotChange !== null || undefined}
          aria-description={cannotChange ?? undefined}
          title={cannotChange ?? undefined}
          onClick={cannotChange === null ? onChangeStatus : undefined}
        >
          {t("jira.work.changeStatus")}
        </Button>
      ) : null}
      {kind === "over" && onGiveAgain ? (
        <Button
          type="button"
          size="sm"
          variant="outline"
          className={ACTION}
          onClick={onGiveAgain}
        >
          {t("jira.work.again")}
        </Button>
      ) : null}
      <span className="flex-1" />
      <Button
        type="button"
        variant="ghost"
        className={QUIET}
        onClick={({ currentTarget }) => unlink(currentTarget)}
      >
        {t("jira.work.unlink")}
      </Button>
    </Frame>
  );
}

/** As high in every state, so that nothing moves when it changes. */
function Frame({
  ref,
  state,
  name,
  label,
  text,
  children,
}: {
  ref?: Ref<HTMLElement>;
  state: WorkState;
  name: string;
  label?: ReactNode;
  text: ReactNode;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  return (
    <section
      ref={ref}
      aria-label={t("jira.work.label")}
      className="mx-3 mb-3 shrink-0 rounded-[10px] border border-border bg-surface-sunken pt-2.5 text-[12.5px]"
    >
      <h3 className="flex items-center gap-2 px-[13px]">
        <StateMark state={state} />
        <span className="min-w-0 truncate font-semibold" title={name}>
          {name}
        </span>
        {label}
      </h3>
      <div className="mx-[13px] mt-1.5 mb-2 h-[3lh] leading-[1.5] text-muted-foreground [&>p]:line-clamp-3 [&>p]:break-words [&>p]:whitespace-pre-line">
        {text}
      </div>
      <div className="flex items-center gap-1.5 pr-1.5 pb-1.5 pl-2">
        {children}
      </div>
    </section>
  );
}

function GoButton({
  sessionId,
  variant,
}: {
  sessionId: string | null;
  variant: "default" | "outline" | "ghost";
}) {
  const { t } = useTranslation();
  return (
    <Button
      type="button"
      size="sm"
      variant={variant}
      className={ACTION}
      disabled={sessionId === null}
      onKeyDown={dropMenuKey}
      onClick={() => {
        if (sessionId) goToTerminal(sessionId);
      }}
    >
      {t("jira.work.go")}
    </Button>
  );
}

/** What Claude wrote last, or why that is not known. */
function Told({ reading }: { reading: Reading | undefined }) {
  const { t } = useTranslation();
  if (!reading) return null;
  const { recap } = reading;
  if (typeof recap === "string") return <p>{t(`terminalInfo.${recap}`)}</p>;
  return <p>{recap?.told?.text ?? t("terminalInfo.empty")}</p>;
}

/** Looks what Claude asks, where nothing has said it. */
function useAsked(
  sessionId: string,
  isWanted: boolean,
  /** Another question has another time. */
  since: number | undefined,
): string | null {
  const { t } = useTranslation();
  const [asks, setAsks] = useState<ClaudeAsks | null>(null);
  useEffect(() => {
    if (!isWanted) return;
    let current = true;
    getClaudeApi()
      .look(sessionId)
      .then((look) => {
        if (current) setAsks(look?.asks ?? null);
      })
      .catch((error) => console.warn("could not look for a question", error));
    return () => {
      current = false;
      setAsks(null);
    };
  }, [sessionId, isWanted, since]);

  switch (asks?.kind) {
    case "questions":
      return asks.questions.map(({ question }) => question).join("\n");
    case "permission":
      return asks.tool
        ? t("agents.wantsTool", { tool: asks.tool })
        : t("agents.wantsPermission");
    case "dialog":
      return t("agents.dialog");
    case "text":
      return asks.text;
    default:
      return null;
  }
}
