import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import type { JiraRow, JiraStatus } from "@/lib/tauri/jira";
import { cn } from "@/lib/utils/cn";
import {
  columnsOf,
  projectOf,
  projectsOf,
  projectsToRead,
  takes,
  type BoardColumn,
} from "./boardColumns";
import { findIssues, statusId } from "./groupIssues";
import { CarriedCard, IssueCard } from "./IssueCard";
import { IssueMark } from "./IssueMarks";
import { canCarry, isAsTaken, useJiraStore } from "./jiraStore";
import { reasonNotMoved } from "./moveNews";
import { focusIssue, isKeyboardFree, issueElement } from "./places";
import { useCardDrag } from "./useCardDrag";
import { useRoving } from "./useRoving";

/** The line above a column, as the signs of the statuses. */
const COLORS: Record<JiraStatus["category"], string> = {
  new: "var(--muted-foreground)",
  indeterminate: "var(--terminal-blue)",
  done: "var(--status-success)",
};

/** What the columns are made of. */
type Content = {
  query: string;
  /** The issues that the search finds. */
  found: JiraRow[];
  statuses: JiraStatus[];
};

function useContent(rows: JiraRow[]): Content {
  const query = useJiraStore((s) => s.query);
  const known = useJiraStore((s) => s.projectStatuses);
  return useMemo(
    () => ({
      query,
      found: findIssues(rows, query),
      statuses: [
        ...projectsOf(rows).flatMap((project) => known[project] ?? []),
        // Those of the issues in any case, also of the ones that are not found.
        ...rows.map(({ status }) => status),
      ],
    }),
    [rows, query, known],
  );
}

/**
 * The same issues in a column for each status, also for those that no issue has.
 * A card can be carried to another column, and asks there whether its issue is to
 * have that status.
 */
export function IssueBoard({
  rows,
  onCarry,
}: {
  rows: JiraRow[];
  /** Hears when a card is taken up and when that is over. */
  onCarry: (isCarrying: boolean) => void;
}) {
  const { i18n } = useTranslation();
  const asked = useJiraStore((s) => s.asked);
  const content = useContent(rows);
  /**
   * From when a card was taken up. What comes meanwhile would move the columns
   * under the pointer, or away from the question.
   */
  const [held, setHeld] = useState<Content | null>(null);
  const shown = held ?? content;
  const columns = useMemo(
    () =>
      columnsOf(
        shown.found.map((row) =>
          row.key === asked?.key ? { ...row, status: asked.to } : row,
        ),
        shown.statuses,
        i18n.language,
      ),
    [shown, asked, i18n.language],
  );
  const { container, stop, onFocus, onKeyDown } = useRoving(
    columns
      .map(({ rows }) => rows.map(({ key }) => key))
      .filter((keys) => keys.length > 0),
  );

  const rowOf = (key: string) => content.found.find((row) => row.key === key);
  const columnOf = (id: string) => columns.find((column) => column.id === id);
  const canTake = (id: string, key: string): boolean => {
    const row = rowOf(key);
    const status = columnOf(id)?.status;
    const { projectStatuses } = useJiraStore.getState();
    if (!row || !status) return false;
    return takes(status, row, projectStatuses[projectOf(key)]);
  };
  const { carried, over, image, onPointerDown, cancel } = useCardDrag(
    container,
    {
      canStart: (key) => canCarry(useJiraStore.getState(), key),
      takes: canTake,
      onStart: () => {
        useJiraStore.getState().putBack();
        setHeld(content);
      },
      onDrop: (id, key) => {
        const status = columnOf(id)?.status;
        if (status) useJiraStore.getState().putCard(key, status);
      },
    },
  );
  const isBusy = carried !== null || asked !== null;
  if (held && !(isBusy && held.query === content.query)) setHeld(null);

  /** The issue in the hand, as it was when it was taken up. */
  const taken = held?.found.find(({ key }) => key === carried?.key);
  const isGone = useJiraStore(
    (s) =>
      carried !== null &&
      !(taken && isAsTaken(s, { key: taken.key, from: taken.status.name })),
  );
  useLayoutEffect(() => {
    if (isGone) cancel();
  }, [isGone, cancel]);
  const isCarrying = carried !== null;
  useEffect(() => {
    onCarry(isCarrying);
    return () => onCarry(false);
  }, [isCarrying, onCarry]);

  const lastAsked = useRef<string | null>(null);
  useLayoutEffect(() => {
    const before = lastAsked.current;
    lastAsked.current = asked?.key ?? null;
    const board = container.current;
    if (before === null || asked || isCarrying || !board) return;
    // The question had the keyboard, or a click on it has given it to what is
    // around: in WebKit, no button gets it that way.
    const now = document.activeElement;
    const isAround =
      now !== null && (now.contains(board) || now.matches("[data-column] ul"));
    if (isKeyboardFree() || isAround) {
      focusIssue(board, issueElement(board, before));
    }
  }, [asked, isCarrying, container]);

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <div
        ref={container}
        data-jira-board
        className="flex min-h-0 flex-1 gap-2.5 overflow-x-auto overflow-y-hidden overscroll-contain p-3 select-none"
        onFocus={onFocus}
        onKeyDown={onKeyDown}
        onPointerDown={onPointerDown}
      >
        {columns.map((column) => (
          <Column
            key={column.id}
            column={column}
            isCarrying={isCarrying}
            isOver={over === column.id}
            isOff={
              carried !== null &&
              taken !== undefined &&
              column.id !== statusId(taken.status) &&
              !canTake(column.id, carried.key)
            }
          >
            {column.rows.map((row) => (
              <IssueCard
                key={row.key}
                row={row}
                isStop={row.key === stop}
                isCarried={row.key === carried?.key}
                isAsked={row.key === asked?.key}
              />
            ))}
          </Column>
        ))}
      </div>
      <Unread rows={rows} />
      {carried && taken
        ? createPortal(
            <CarriedCard ref={image} row={taken} width={carried.width} />,
            document.body,
          )
        : null}
    </div>
  );
}

/** Thin when it has no card, and wider while one can be put into it. */
function Column({
  column: { id, status, rows },
  isCarrying,
  isOver,
  isOff,
  children,
}: {
  column: BoardColumn;
  isCarrying: boolean;
  /** The card would come here. */
  isOver: boolean;
  /** It does not take the card. */
  isOff: boolean;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  const isStrip = rows.length === 0;
  return (
    <section
      data-column={id}
      data-over={isOver || undefined}
      data-faded={isOff || undefined}
      style={{ "--column": COLORS[status.category] } as CSSProperties}
      className={cn(
        "flex min-h-0 flex-col overflow-hidden rounded-[10px] border border-transparent bg-[color-mix(in_oklab,var(--card)_58%,var(--background))] data-faded:opacity-40 data-over:border-(--column) data-over:bg-[color-mix(in_oklab,var(--column)_13%,var(--background))]",
        // Afterwards all of it stands at once, or the question would still move.
        isCarrying &&
          "transition-[flex-basis,min-width,background-color,border-color,opacity] duration-150 ease-out",
        !isStrip
          ? "max-w-[360px] min-w-[196px] flex-[1_1_0px]"
          : isCarrying
            ? "min-w-[124px] flex-[0_0_124px]"
            : "min-w-[42px] flex-[0_0_42px]",
      )}
    >
      <h3
        title={
          isStrip
            ? t("jira.board.emptyNamed", { status: status.name })
            : status.name
        }
        className={cn(
          "flex items-center font-semibold shadow-[inset_0_2px_0_var(--column)]",
          isStrip
            ? "min-h-0 flex-1 flex-col gap-2.5 py-3"
            : "h-10 shrink-0 gap-2 px-3",
        )}
      >
        <IssueMark
          kind="status"
          name={status.name}
          category={status.category}
          isNamedBeside
        />
        <bdi
          className={cn(
            "min-w-0",
            !isStrip
              ? "truncate"
              : isCarrying
                ? "line-clamp-4 w-full px-2 text-center font-medium break-words"
                : "min-h-0 truncate font-medium text-muted-foreground [writing-mode:vertical-rl]",
          )}
        >
          {status.name}
        </bdi>{" "}
        {isStrip ? (
          <span className="sr-only">{t("jira.board.empty")}</span>
        ) : (
          <span className="ml-auto min-w-5 shrink-0 rounded-full bg-accent px-1.5 text-center text-[12px] font-medium text-muted-foreground tabular-nums">
            {rows.length}
          </span>
        )}
      </h3>
      {isStrip ? null : (
        <ul
          // By itself, Chromium would make a stop of it once it can be scrolled.
          tabIndex={-1}
          className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto overscroll-contain px-2 pt-0.5 pb-2.5 outline-none in-data-card-drag:*:pointer-events-none"
        >
          {children}
        </ul>
      )}
    </section>
  );
}

/** Below the columns, where it moves none of them when it comes. */
function Unread({ rows }: { rows: JiraRow[] }) {
  const { t } = useTranslation();
  const errors = useJiraStore((s) => s.projectErrors);
  const isReading = useJiraStore((s) => s.pending.statuses !== undefined);
  const readAgain = useJiraStore((s) => s.readStatusesAgain);
  const error = projectsToRead(rows)
    .map((project) => errors[project])
    .find(Boolean);
  if (!error) return null;
  const text = [t("jira.board.unread"), reasonNotMoved(error, t)]
    .filter(Boolean)
    .join(" ");
  return (
    <div className="flex h-8 shrink-0 items-center gap-3 px-4 pb-2 text-[12.5px] text-muted-foreground">
      <p role="status" title={text} className="min-w-0 truncate">
        {text}
      </p>
      <Button
        type="button"
        size="xs"
        variant="ghost"
        className="text-foreground aria-disabled:opacity-50"
        aria-disabled={isReading || undefined}
        onClick={() => {
          if (!isReading) void readAgain();
        }}
      >
        {t("common.actions.retry")}
      </Button>
    </div>
  );
}
