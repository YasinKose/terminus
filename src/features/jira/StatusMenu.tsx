import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ComponentProps,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
  type Ref,
} from "react";
import { useTranslation } from "react-i18next";
import {
  ArrowSquareOutIcon,
  CaretDownIcon,
  CheckIcon,
  WarningIcon,
} from "@/components/icons";
import { Spinner } from "@/components/Spinner";
import { Button } from "@/components/ui/button";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import type { ErrorPayload } from "@/lib/tauri/commands";
import type { JiraIssue, JiraStatus } from "@/lib/tauri/jira";
import { openWebUrl } from "@/lib/tauri/links";
import { cn } from "@/lib/utils/cn";
import { dropHeldKey, oneAnswerPerKey } from "@/lib/utils/dropHeldKey";
import { inOrder } from "./groupIssues";
import { IssueMark } from "./IssueMarks";
import {
  issueId,
  moveOf,
  neededStep,
  payloadOf,
  useJiraStore,
  type JiraMove,
} from "./jiraStore";
import { reasonNotMoved, sentenceOfJira } from "./moveNews";

const ACTION = "h-[29px] rounded-[7px] px-[13px] text-[12.5px]!";
/** It keeps the keyboard, which a disabled button would lose. */
const OFF = "aria-disabled:pointer-events-none aria-disabled:opacity-50";

/** Why no status can be changed now, or null. */
export function useCannotChange(): string | null {
  const { t } = useTranslation();
  const isLost = useJiraStore((s) => neededStep(s.error) !== null);
  return isLost ? t("jira.status.disconnected") : null;
}

/** The issue itself, or first whose Jira it is. */
export const useIsReading = () =>
  useJiraStore(
    (s) => s.pending.detail !== undefined || s.pending.check !== undefined,
  );

/**
 * The status of an issue, as a button that changes it: first to choose one, and
 * then to confirm it in the same place. Only the button of `Question` sends
 * something to Jira, as that of `CardQuestion` on the board.
 */
export function StatusMenu({
  issue,
  open,
  onOpenChange,
  covers = false,
}: {
  issue: JiraIssue;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Its list cannot be seen, so the question says which issue it is about. */
  covers?: boolean;
}) {
  const { t } = useTranslation();
  const { key, status } = issue;
  const site = useJiraStore((s) => s.context?.site ?? "");
  const url = issueId({ site, key });
  const move = useJiraStore((s) => moveOf(s, key));
  const cannotChange = useCannotChange();
  const isSending = move?.state === "sending";
  const isReading = useIsReading();
  /** Nobody has looked at it yet, so nothing is said about it before that. */
  const isAwaited = move?.state === "sent" && isReading;

  const [wanted, setWanted] = useState<JiraStatus | null>(null);
  // Closed in whichever way, or done by somebody else meanwhile.
  if (wanted && (!open || wanted.name === status.name)) setWanted(null);
  const asked = isSending ? move.to : wanted?.name;

  const { statuses, failure, readAgain } = useStatuses(key, open && !move);
  const all = inOrder(withPresent(statuses ?? [], status));

  const content = useRef<HTMLDivElement>(null);
  /** What has the keyboard when a step begins. */
  const first = useRef<HTMLButtonElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const opener = useRef<Element | null>(null);
  const step = isAwaited
    ? "menu"
    : move && !isSending
      ? "outcome"
      : asked
        ? "question"
        : "menu";
  const found = move?.found ?? null;
  const takeKeyboard = () =>
    (first.current ?? content.current)?.focus({ preventScroll: true });
  useLayoutEffect(() => {
    if (open) opener.current = document.activeElement;
  }, [open]);
  useLayoutEffect(() => {
    const now = document.activeElement;
    // Something that is still there has it, such as the button that sends.
    const isTaken = now !== content.current && content.current?.contains(now);
    if (open && content.current && !isTaken) takeKeyboard();
  }, [open, step, statuses, failure, found]);

  const giveBack = () => {
    const before = opener.current;
    // On a Mac a button that is clicked does not get the keyboard.
    const isOpener =
      before instanceof HTMLButtonElement &&
      before.closest("[data-jira-detail]") !== null;
    (isOpener ? before : trigger.current)?.focus({ preventScroll: true });
  };
  const openInJira = () => {
    openWebUrl(url);
    onOpenChange(false);
  };
  /** Forgets what was said there, and stays open. */
  const toStatuses = () => {
    setWanted(null);
    onOpenChange(true);
  };
  const canGoBack = wanted !== null && !move;
  const isAnswered = move?.state === "refused" || found !== null;

  return (
    <Popover
      modal
      open={open}
      onOpenChange={(next) => onOpenChange(next && !cannotChange)}
    >
      <PopoverTrigger
        ref={trigger}
        aria-label={[
          t("jira.status.current", { status: status.name }),
          ...(isSending ? [t("jira.status.sending")] : []),
        ].join(". ")}
        aria-disabled={cannotChange ? true : undefined}
        aria-description={cannotChange ?? undefined}
        title={cannotChange ?? status.name}
        className="-ml-2 flex h-[26px] max-w-[calc(100%+8px)] min-w-0 items-center gap-[7px] rounded-md px-2 text-left outline-none transition-colors duration-150 hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring/60 aria-disabled:cursor-default aria-disabled:hover:bg-transparent aria-expanded:bg-accent"
      >
        <StatusName status={status} className="truncate" />
        {isSending ? (
          <Spinner className="-mr-[3px] shrink-0" />
        ) : (
          <CaretDownIcon
            aria-hidden
            className={cn(
              "size-[11px] shrink-0 text-muted-foreground",
              cannotChange && "opacity-40",
            )}
          />
        )}
      </PopoverTrigger>
      <PopoverContent
        ref={content}
        data-jira-status
        tabIndex={-1}
        aria-label={t("jira.status.change")}
        collisionPadding={8}
        className="w-[272px] rounded-[9px] text-[13px] leading-[1.45]"
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          takeKeyboard();
        }}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          giveBack();
        }}
        onKeyDownCapture={oneAnswerPerKey.onKeyDownCapture}
        onKeyDown={goThrough}
        onEscapeKeyDown={(event) => {
          dropHeldKey(event);
          if (!canGoBack && !isAnswered) return;
          event.preventDefault();
          toStatuses();
        }}
      >
        {step === "menu" ? (
          <div key="menu">
            {isAwaited ? (
              <Reading>{t("jira.detail.reading")}</Reading>
            ) : statuses ? (
              all.map((one) => {
                const isPresent = one.name === status.name;
                return (
                  <Item
                    key={one.name}
                    ref={isPresent ? first : undefined}
                    aria-current={isPresent || undefined}
                    onClick={() =>
                      isPresent ? onOpenChange(false) : setWanted(one)
                    }
                  >
                    <StatusName status={one} className="flex-1 break-words" />
                    {isPresent ? (
                      <CheckIcon className="size-3.5 shrink-0" aria-hidden />
                    ) : null}
                  </Item>
                );
              })
            ) : failure ? (
              <>
                <p
                  role="alert"
                  className="px-[9px] py-1.5 text-pretty break-words text-muted-foreground"
                >
                  {t("jira.status.failed")} {reasonNotMoved(failure, t)}
                </p>
                <Item ref={first} onClick={readAgain}>
                  {t("common.actions.retry")}
                </Item>
              </>
            ) : (
              <Reading>{t("jira.status.reading")}</Reading>
            )}
            <div className="-mx-1 my-1 h-px bg-border" />
            <Item onClick={openInJira}>
              <ArrowSquareOutIcon
                className="size-3.5 shrink-0 text-muted-foreground"
                aria-hidden
              />
              {t("jira.detail.open")}
            </Item>
          </div>
        ) : step === "outcome" && move ? (
          <Outcome
            key="outcome"
            first={first}
            move={move}
            onBack={toStatuses}
            onOpenInJira={openInJira}
          />
        ) : asked ? (
          <Question
            key="question"
            first={first}
            issueKey={key}
            isNamed={covers}
            wanted={all.find(({ name }) => name === asked) ?? null}
            name={asked}
            isSending={isSending}
            onBack={toStatuses}
          />
        ) : null}
      </PopoverContent>
    </Popover>
  );
}

/** Mostly that is done at once, and it would only flash. */
const Reading = ({ children }: { children: ReactNode }) => (
  <p
    role="status"
    className="flex h-[29px] items-center px-[9px] text-muted-foreground transition-opacity delay-150 duration-150 starting:opacity-0"
  >
    {children}
  </p>
);

function withPresent(all: JiraStatus[], present: JiraStatus): JiraStatus[] {
  return all.some(({ name }) => name === present.name) ? all : [present, ...all];
}

/** Read when they are wanted for the first time, and again when that failed. */
function useStatuses(key: string, isWanted: boolean) {
  const [statuses, setStatuses] = useState<JiraStatus[] | null>(null);
  const [failure, setFailure] = useState<ErrorPayload | null>(null);
  const isMissing = isWanted && statuses === null && failure === null;
  useEffect(() => {
    if (!isMissing) return;
    let current = true;
    useJiraStore
      .getState()
      .statuses(key)
      .then(
        (found) => {
          if (current) setStatuses(found);
        },
        (error: unknown) => {
          if (current) setFailure(payloadOf(error));
        },
      );
    return () => {
      current = false;
    };
  }, [key, isMissing]);
  // The next time the menu opens, it is tried again.
  if (!isWanted && failure !== null) setFailure(null);
  const readAgain = () => {
    setStatuses(null);
    setFailure(null);
  };
  return { statuses, failure, readAgain };
}

function StatusName({
  status: { name, category },
  className,
}: {
  status: JiraStatus;
  className?: string;
}) {
  return (
    <>
      <IssueMark kind="status" name={name} category={category} isNamedBeside />
      <bdi className={cn("min-w-0", className)}>{name}</bdi>
    </>
  );
}

function Item({ className, ...props }: ComponentProps<"button">) {
  return (
    <button
      type="button"
      className={cn(
        "flex min-h-[29px] w-full cursor-default items-center gap-[9px] rounded-md px-[9px] py-[5px] text-left outline-none hover:bg-accent focus:bg-accent",
        className,
      )}
      {...props}
    />
  );
}

/** Only its button changes the status. */
function Question({
  first,
  issueKey,
  isNamed,
  wanted,
  name,
  isSending,
  onBack,
}: {
  first: Ref<HTMLButtonElement>;
  issueKey: string;
  isNamed: boolean;
  /** Null when only its name is known by now. */
  wanted: JiraStatus | null;
  name: string;
  isSending: boolean;
  onBack: () => void;
}) {
  const { t } = useTranslation();
  const moveIssue = useJiraStore((s) => s.move);
  // One at a time goes to Jira.
  const other = useJiraStore((s) =>
    s.moving !== null && !isSending ? s.moves[s.moving] : undefined,
  );
  const account = useJiraStore((s) => s.context?.account);
  // What another account changes is not for this one.
  const wait =
    other?.account === account
      ? t("jira.status.wait", { key: other?.key })
      : t("jira.status.problem.busy");
  const isOff = isSending || other !== undefined;
  const said = useId();
  return (
    <Step
      id={said}
      lead={isNamed ? issueKey : null}
      mark={wanted ? <StatusSign status={wanted} /> : null}
      title={t("jira.status.question", { status: name })}
      text={t("jira.status.consequence")}
      note={other ? wait : null}
    >
      <Button
        type="button"
        size="sm"
        className={cn(ACTION, OFF)}
        aria-describedby={said}
        aria-disabled={isOff || undefined}
        onClick={({ detail }) => {
          // The second click of the one that has chosen the status.
          if (isOff || detail > 1) return;
          void moveIssue(issueKey, name);
        }}
      >
        <OneOf
          shown={isSending ? 1 : 0}
          labels={[t("jira.status.confirm"), t("jira.status.sending")]}
        />
      </Button>
      <Button
        ref={first}
        type="button"
        size="sm"
        variant="outline"
        className={cn(ACTION, OFF)}
        aria-describedby={said}
        aria-disabled={isSending || undefined}
        onClick={() => {
          if (!isSending) onBack();
        }}
      >
        {t("jira.status.leave")}
      </Button>
    </Step>
  );
}

/** Why nothing has changed, or that nobody knows it. */
function Outcome({
  first,
  move: { state, error, found },
  onBack,
  onOpenInJira,
}: {
  first: Ref<HTMLButtonElement>;
  move: JiraMove;
  onBack: () => void;
  onOpenInJira: () => void;
}) {
  const { t } = useTranslation();
  const refresh = useJiraStore((s) => s.refresh);
  const isReading = useIsReading();
  /** Why it could not be read again. */
  const problem = useJiraStore((s) => s.checkError ?? s.detailError);
  const isRefused = state === "refused";
  const isAnswered = isRefused || found !== null;
  const title = !isRefused
    ? t("jira.status.unknown")
    : t(
        error?.code === "JIRA_REFUSED"
          ? "jira.status.refused"
          : "jira.status.notSent",
      );
  const sentence = sentenceOfJira(error);
  const known = found
    ? t("jira.status.found", { status: found })
    : problem && !isReading
      ? reasonNotMoved(problem, t)
      : null;
  const said = sentence && t("jira.status.said", { reason: sentence });
  const text = isRefused
    ? error && reasonNotMoved(error, t)
    : [known, said].filter(Boolean).join("\n");
  return (
    <Step
      role="alert"
      mark={
        <WarningIcon
          weight="fill"
          className="size-3.5 text-status-warning"
          aria-hidden
        />
      }
      title={title}
      text={text}
    >
      {isAnswered ? (
        <Button
          key="back"
          ref={first}
          type="button"
          size="sm"
          variant="outline"
          className={ACTION}
          onClick={onBack}
        >
          {t("jira.status.again")}
        </Button>
      ) : (
        <Button
          key="read"
          ref={first}
          type="button"
          size="sm"
          variant="outline"
          className={cn(ACTION, OFF)}
          aria-disabled={isReading || undefined}
          onClick={() => {
            if (!isReading) void refresh(true);
          }}
        >
          {t("jira.status.readAgain")}
        </Button>
      )}
      <Button
        type="button"
        size="sm"
        variant="outline"
        className={ACTION}
        onClick={onOpenInJira}
      >
        {t("jira.detail.open")}
      </Button>
    </Step>
  );
}

const StatusSign = ({ status: { name, category } }: { status: JiraStatus }) => (
  <IssueMark kind="status" name={name} category={category} isNamedBeside />
);

function Step({
  id,
  role,
  lead = null,
  mark,
  title,
  text,
  note = null,
  children,
}: {
  /** Of all that it says before its buttons. */
  id?: string;
  role?: "alert";
  lead?: ReactNode;
  mark: ReactNode;
  title: string;
  text: ReactNode;
  note?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="px-[9px] py-2">
      <div id={id} role={role}>
        {lead ? (
          <p
            translate="no"
            className="mb-1 text-[12px] text-muted-foreground tabular-nums"
          >
            {lead}
          </p>
        ) : null}
        <p className="flex gap-2 font-semibold">
          <span className="flex h-[1lh] shrink-0 items-center">{mark}</span>
          <span className="min-w-0 text-pretty break-words">{title}</span>
        </p>
        {text ? (
          <p className="mt-[3px] text-pretty break-words whitespace-pre-line text-muted-foreground">
            {text}
          </p>
        ) : null}
      </div>
      {note ? (
        <p role="status" className="mt-1.5 text-pretty text-status-warning">
          {note}
        </p>
      ) : null}
      <div className="mt-[11px] flex flex-wrap gap-[7px]">{children}</div>
    </div>
  );
}

/** As wide with each of its words, so that nothing beside it moves. */
function OneOf({ labels, shown }: { labels: string[]; shown: number }) {
  return (
    <span className="grid">
      {labels.map((label, index) => (
        <span
          key={label}
          className={cn("col-start-1 row-start-1", index !== shown && "invisible")}
          aria-hidden={index !== shown || undefined}
        >
          {label}
        </span>
      ))}
    </span>
  );
}

/** With the arrows, beside Tab. */
function goThrough(event: ReactKeyboardEvent<HTMLElement>): void {
  const steps: Record<string, 1 | -1> = {
    ArrowDown: 1,
    ArrowRight: 1,
    ArrowUp: -1,
    ArrowLeft: -1,
  };
  const by = steps[event.key];
  if (!by || event.metaKey || event.ctrlKey || event.altKey) return;
  const buttons = [...event.currentTarget.querySelectorAll("button")];
  if (buttons.length === 0) return;
  event.preventDefault();
  const now = buttons.findIndex((one) => one === document.activeElement);
  const next = now < 0 ? (by > 0 ? 0 : -1) : (now + by) % buttons.length;
  buttons.at(next)?.focus();
}
