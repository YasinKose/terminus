import {
  memo,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import {
  ArrowLeftIcon,
  ArrowSquareOutIcon,
  LinkSimpleIcon,
  PaperclipIcon,
  XIcon,
} from "@/components/icons";
import { Spinner } from "@/components/Spinner";
import {
  terminalOf,
  useSessionMemory,
} from "@/features/sessions/sessionMemory";
import { useUiStore } from "@/features/ui/uiStore";
import { copyText } from "@/lib/tauri/clipboard";
import type { JiraIssue, JiraRow } from "@/lib/tauri/jira";
import { openWebUrl } from "@/lib/tauri/links";
import { cn } from "@/lib/utils/cn";
import { dropMenuKey } from "@/lib/utils/dropHeldKey";
import { ClaudeBox, LINK } from "./ClaudeBox";
import { forgetFailure } from "./failures";
import { canGive } from "./GiveButton";
import { isOverIn, useIsOver } from "./isOver";
import { IssueMark } from "./IssueMarks";
import { IssueText } from "./IssueText";
import { neededStep, rowOf, useJiraStore } from "./jiraStore";
import { JiraButton } from "./JiraButton";
import { launchIssue, stopWaiting } from "./launch";
import { LinkedTerminal, StartingTerminal } from "./LinkedTerminal";
import { Failure } from "./Notices";
import { PersonMark } from "./PersonMark";
import { isKeyboardFree } from "./places";
import { StatusMenu, useIsReading } from "./StatusMenu";
import { useIssueWork } from "./useIssueWork";
import { When } from "./When";

/** Rust gives no more of them, so with this many there can be older ones. */
const MAX_COMMENTS = 20;

const useIssueUrl = (key: string) =>
  useJiraStore((s) => (s.context ? `${s.context.site}/browse/${key}` : ""));

/**
 * The chosen issue beside the others, or over them where there is no room.
 * What the list knows of it stands there until all of it is read.
 */
export function IssuePane({
  issueKey,
  row,
  covers,
  onClose,
  onBoxReady,
}: {
  issueKey: string;
  row: JiraRow | null;
  covers: boolean;
  onClose: () => void;
  /** Hears whether the issue can be given to Claude with the keyboard. */
  onBoxReady: (isReady: boolean) => void;
}) {
  const { t } = useTranslation();
  const url = useIssueUrl(issueKey);
  const issue = useJiraStore((s) => s.detail?.value ?? null);
  // The others stand above the list. Where that is covered, they stand here,
  // and a lost connection comes first, as nothing helps before it is back.
  const error = useJiraStore((s) => {
    if (covers && neededStep(s.error)) return s.error;
    return s.detailError ?? (covers ? s.error : null);
  });
  const isReading = useIsReading();
  // The other tab can know more of it.
  const isGivable = useJiraStore((s) => canGive(rowOf(s, issueKey), issue));
  const known = issue ?? row;
  const text = useRef<HTMLDivElement>(null);

  // What it covers can have no keyboard.
  useLayoutEffect(() => {
    const now = document.activeElement;
    const isOurs = !now || now.contains(text.current) || now.closest("[inert]");
    if (covers && isOurs) text.current?.focus({ preventScroll: true });
  }, [covers, issueKey]);

  const copy = async () => {
    if (await copyText(url)) toast.success(t("jira.detail.copied"));
  };

  return (
    <aside
      aria-label={known ? `${issueKey}: ${known.title}` : issueKey}
      data-jira-detail
      className={cn(
        "flex min-h-0 shrink-0 flex-col bg-[color-mix(in_oklab,var(--card)_45%,var(--background))] transition-[opacity,translate] duration-150 ease-out motion-reduce:transition-none starting:translate-x-2 starting:opacity-0",
        covers ? "absolute inset-0 z-20" : "w-[468px] border-l border-border/50",
      )}
    >
      <header className="flex h-11 shrink-0 items-center gap-2 pr-2 pl-5 text-[12.5px] text-muted-foreground">
        {covers ? (
          <JiraButton
            label={t("jira.detail.back")}
            className="-ml-3"
            onKeyDown={dropMenuKey}
            onClick={onClose}
          >
            <ArrowLeftIcon className="size-4" aria-hidden />
          </JiraButton>
        ) : null}
        <IssueMark kind="type" name={known?.issueType ?? null} />
        <span
          translate="no"
          className="shrink-0 whitespace-nowrap tabular-nums select-text"
        >
          {issueKey}
        </span>
        {issue?.updated ? (
          <span className="min-w-0 truncate text-[12px] text-(--jira-dim)">
            {t("jira.detail.updated")} <When written={issue.updated} />
          </span>
        ) : null}
        <span className="flex-1" />
        <JiraButton
          label={t("jira.detail.copyLink")}
          onClick={() => void copy()}
        >
          <LinkSimpleIcon className="size-4" aria-hidden />
        </JiraButton>
        <JiraButton
          label={t("jira.detail.open")}
          onClick={() => openWebUrl(url)}
        >
          <ArrowSquareOutIcon className="size-4" aria-hidden />
        </JiraButton>
        {covers ? null : (
          <JiraButton
            label={t("common.actions.close")}
            onKeyDown={dropMenuKey}
            onClick={onClose}
          >
            <XIcon className="size-4" aria-hidden />
          </JiraButton>
        )}
      </header>
      {error ? <Failure error={error} /> : null}
      <div
        // Another issue begins at its top.
        key={issueKey}
        ref={text}
        role="group"
        aria-label={issueKey}
        tabIndex={0}
        className={cn(
          "@container/issue min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 pb-5 outline-none focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring/50",
          error ? "pt-3.5" : "pt-0.5",
        )}
      >
        {issue ? (
          <IssueDetail issue={issue} covers={covers} />
        ) : (
          <>
            {row ? <Summary issue={row} /> : null}
            {isReading ? (
              <p
                role="status"
                className="mt-6 flex items-center gap-2 text-muted-foreground"
              >
                <Spinner />
                {t("jira.detail.reading")}
              </p>
            ) : error ? null : (
              <p className="mt-6 text-muted-foreground">
                {t("jira.detail.unread")}
              </p>
            )}
          </>
        )}
      </div>
      <Work
        // The part above has the key alone.
        key={`work ${issueKey}`}
        issueKey={issueKey}
        issue={issue}
        isGivable={isGivable}
        onBoxReady={onBoxReady}
        onLeave={() => text.current?.focus({ preventScroll: true })}
        onChangeStatus={() => {
          // It opens there, at the status.
          if (text.current) text.current.scrollTop = 0;
          useJiraStore.getState().chooseStatus(issueKey);
        }}
      />
    </aside>
  );
}

/** Whether the user has the box of this issue before them. */
function isBoxShown(site: string, key: string): boolean {
  const state = useJiraStore.getState();
  const terminal = terminalOf(useSessionMemory.getState().entries, { site, key });
  return (
    useUiStore.getState().jira !== null &&
    state.context?.site === site &&
    state.selected === key &&
    canGive(rowOf(state, key), state.detail?.value) &&
    (terminal === null || isOverIn(terminal))
  );
}

/** What Claude does for the issue, or where it is given to Claude. */
function Work({
  issueKey,
  issue,
  isGivable,
  onBoxReady,
  onLeave,
  onChangeStatus,
}: {
  issueKey: string;
  /** Null until it is read. */
  issue: JiraIssue | null;
  /** Also again, when a terminal has it. */
  isGivable: boolean;
  onBoxReady: (isReady: boolean) => void;
  /** What had the keyboard here is about to go. */
  onLeave: () => void;
  onChangeStatus: () => void;
}) {
  const { t } = useTranslation();
  const { terminal, start, failure } = useIssueWork(issueKey);
  const site = useJiraStore((s) => s.context?.site ?? null);
  const isOver = useIsOver(terminal ?? "");
  /** The terminal in whose place the user wants to give the issue to another. */
  const [replaced, setReplaced] = useState<string | null>(null);
  // They have gone on with that one.
  if (replaced !== null && !isOver) setReplaced(null);
  /** From before the user came here, so it is no news. */
  const [oldFailure] = useState(failure);

  const canStart = issue !== null && site !== null && isGivable;
  // Never in place of a terminal in which Claude works or asks: that would be
  // hidden, and a second Claude would come to the same issue.
  const isAgain = isOver && (terminal === replaced || failure !== null);
  const isBox = !start && canStart && (terminal === null || isAgain);

  const hadBox = useRef(false);
  useLayoutEffect(() => {
    // It can go by itself, and the next keys would go nowhere.
    if (hadBox.current && !isBox && isKeyboardFree()) onLeave();
    hadBox.current = isBox;
  });

  const cancel = () => {
    onLeave();
    setReplaced(null);
    if (site !== null) forgetFailure({ site, key: issueKey });
  };
  const giveAgain = () => {
    setReplaced(terminal);
    // The box takes the keyboard.
    useJiraStore.setState({ giving: issueKey });
  };
  const giveUp = () => {
    onLeave();
    if (site !== null) stopWaiting({ site, key: issueKey });
    if (canStart) giveAgain();
  };

  return (
    <>
      {/* There before the box comes back with the same words, or nobody would
          hear them: only what comes into it is read out. */}
      <p role="status" className="sr-only">
        {isBox && failure && failure !== oldFailure
          ? `${t("jira.give.failed")}. ${failure.reason}`
          : null}
      </p>
      {start ? (
        <StartingTerminal
          key={start.since}
          start={start}
          compact={false}
          onGiveUp={giveUp}
        />
      ) : isBox ? (
        <ClaudeBox
          issue={issue}
          failure={failure}
          onStart={async (projectId, text) => {
            const link = { site, key: issueKey, title: issue.title };
            try {
              await launchIssue(link, projectId, text, terminal);
            } catch (error) {
              // Said twice, one would lie over the other.
              if (!isBoxShown(site, issueKey)) throw error;
            }
          }}
          onCancel={terminal ? cancel : undefined}
          onReady={onBoxReady}
        />
      ) : terminal ? (
        <LinkedTerminal
          key={terminal}
          sessionId={terminal}
          compact={false}
          onGiveAgain={canStart ? giveAgain : undefined}
          onChangeStatus={issue ? onChangeStatus : undefined}
        />
      ) : null}
    </>
  );
}

/** All that was read of an issue. Not drawn again with each key in the search. */
export const IssueDetail = memo(function IssueDetail({
  issue,
  covers = false,
}: {
  issue: JiraIssue;
  covers?: boolean;
}) {
  const { t } = useTranslation();
  const url = useIssueUrl(issue.key);
  const { description, subtasks, attachments, comments, lacksComments } = issue;
  const done = subtasks.filter(({ status }) => status.category === "done");
  const isChoosing = useJiraStore((s) => s.choosing === issue.key);
  const chooseStatus = useJiraStore((s) => s.chooseStatus);

  return (
    <>
      <Summary
        issue={issue}
        parent={issue.parent}
        reporter={issue.reporter}
        status={
          <StatusMenu
            key={issue.key}
            issue={issue}
            open={isChoosing}
            onOpenChange={(open) => chooseStatus(open ? issue.key : null)}
            covers={covers}
          />
        }
      />
      <Part title={t("jira.detail.description")}>
        {description.trim() ? (
          <IssueText text={description} issueUrl={url} />
        ) : (
          <p className="text-muted-foreground">
            {t("jira.detail.noDescription")}
          </p>
        )}
      </Part>
      {subtasks.length > 0 ? (
        <Part
          title={t("jira.detail.subtasks")}
          note={t("jira.detail.subtasksDone", {
            done: done.length,
            all: subtasks.length,
          })}
        >
          <ul className="border-b border-border/30">
            {subtasks.map(({ key, title, status }) => (
              <li
                key={key}
                className="flex h-8 items-center gap-2.5 border-t border-border/30"
              >
                <IssueMark
                  kind="status"
                  name={status.name}
                  category={status.category}
                />
                <span
                  translate="no"
                  className="shrink-0 text-[12.5px] text-muted-foreground tabular-nums"
                >
                  {key}
                </span>
                <span
                  title={title}
                  className={cn(
                    "truncate",
                    status.category === "done" && "text-muted-foreground",
                  )}
                >
                  {title}
                </span>
              </li>
            ))}
          </ul>
        </Part>
      ) : null}
      {attachments.length > 0 ? (
        <Part title={t("jira.detail.attachments")}>
          <ul className="flex flex-wrap gap-2">
            {attachments.map((name, index) => (
              <li
                key={index}
                className="flex min-h-[30px] max-w-full items-center gap-[7px] rounded-[7px] border border-border/50 px-[11px] py-1"
              >
                <PaperclipIcon className="size-3.5 shrink-0" aria-hidden />
                {/* Claude gets all of it, so all of it is there to read. */}
                <span className="min-w-0 [overflow-wrap:anywhere]">{name}</span>
              </li>
            ))}
          </ul>
        </Part>
      ) : null}
      {comments.length > 0 || lacksComments ? (
        <Part
          title={t("jira.detail.comments")}
          note={
            comments.length === 0
              ? undefined
              : lacksComments || comments.length < MAX_COMMENTS
                ? String(comments.length)
                : t("jira.detail.latest", { limit: comments.length })
          }
        >
          <ul className="space-y-3 pt-1">
            {comments.map(({ author, created, body }, index) => (
              <li
                key={index}
                className="grid grid-cols-[24px_minmax(0,1fr)] gap-2.5"
              >
                <PersonMark
                  name={author}
                  isNamedBeside
                  className="size-6 text-[10.5px]"
                />
                <div className="min-w-0">
                  <p className="break-words">
                    <span className="font-semibold">{author}</span>{" "}
                    {created ? (
                      <When
                        written={created}
                        className="ml-[3px] text-[12px] text-(--jira-dim)"
                      />
                    ) : null}
                  </p>
                  <IssueText
                    text={body}
                    issueUrl={url}
                    className="text-[13px] leading-[1.5]"
                  />
                </div>
              </li>
            ))}
          </ul>
          {lacksComments ? <NewerMissing /> : null}
        </Part>
      ) : null}
    </>
  );
});

/** In place of the newest comments. Without it, those above would pass for all. */
function NewerMissing() {
  const { t } = useTranslation();
  const refresh = useJiraStore((s) => s.refresh);
  const isReading = useIsReading();
  const readAgain = async (button: HTMLElement) => {
    const text = button.closest<HTMLElement>("[role=group]");
    await refresh(true);
    // The button is gone once they are there.
    if (isKeyboardFree()) text?.focus({ preventScroll: true });
  };
  return (
    <p className="mt-3 text-[12.5px] text-status-warning">
      {t("jira.detail.lacksComments")}{" "}
      <button
        type="button"
        className={cn(
          LINK,
          "aria-disabled:cursor-default aria-disabled:opacity-50",
        )}
        aria-disabled={isReading || undefined}
        onClick={({ currentTarget }) => {
          if (!isReading) void readAgain(currentTarget);
        }}
      >
        {t("common.actions.retry")}
      </button>
    </p>
  );
}

/** What it is, and how it stands. */
function Summary({
  issue: { title, status, priority },
  parent = null,
  reporter = null,
  status: statusMenu,
}: {
  issue: Pick<JiraIssue, "title" | "status" | "priority">;
  parent?: JiraIssue["parent"];
  reporter?: string | null;
  /** To change it, once the issue is read. */
  status?: ReactNode;
}) {
  const { t } = useTranslation();
  return (
    <>
      <h2 className="text-lg leading-[1.32] font-semibold tracking-[-0.012em] text-balance break-words select-text">
        {title}
      </h2>
      <dl className="mt-3.5 grid grid-cols-[78px_minmax(0,1.2fr)_70px_minmax(0,1fr)] items-center gap-x-2.5 gap-y-1 @max-[380px]/issue:grid-cols-[78px_minmax(0,1fr)]">
        <Fact name={t("jira.detail.status")} title={status.name}>
          {statusMenu ?? (
            <>
              <IssueMark
                kind="status"
                name={status.name}
                category={status.category}
                isNamedBeside
              />
              <bdi className="truncate">{status.name}</bdi>
            </>
          )}
        </Fact>
        {priority ? (
          <Fact name={t("jira.detail.priority")} title={priority}>
            <IssueMark kind="priority" name={priority} isNamedBeside />
            <span className="truncate">{priority}</span>
          </Fact>
        ) : null}
        {parent ? (
          <Fact
            name={t("jira.detail.parent")}
            title={`${parent.key}: ${parent.title}`}
          >
            <span className="truncate">{parent.title}</span>
          </Fact>
        ) : null}
        {reporter ? (
          <Fact name={t("jira.detail.reporter")} title={reporter}>
            <PersonMark name={reporter} isNamedBeside />
            <span className="truncate">{reporter}</span>
          </Fact>
        ) : null}
      </dl>
    </>
  );
}

function Fact({
  name,
  title,
  children,
}: {
  name: string;
  title: string;
  children: ReactNode;
}) {
  return (
    <>
      <dt className="text-[12.5px] text-(--jira-dim)">{name}</dt>
      <dd
        title={title}
        className="flex min-h-[26px] min-w-0 items-center gap-[7px]"
      >
        {children}
      </dd>
    </>
  );
}

function Part({
  title,
  note,
  children,
}: {
  title: string;
  note?: string;
  children: ReactNode;
}) {
  return (
    <section>
      <h3 className="mt-[22px] mb-[7px] flex items-center gap-2 text-[13px] font-semibold">
        {title}
        {note ? (
          <span className="font-normal text-(--jira-dim) tabular-nums">
            {note}
          </span>
        ) : null}
      </h3>
      {children}
    </section>
  );
}
