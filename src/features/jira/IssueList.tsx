import { memo, useId, type CSSProperties } from "react";
import { useTranslation } from "react-i18next";
import type { JiraRow } from "@/lib/tauri/jira";
import { cn } from "@/lib/utils/cn";
import { canGive, GiveButton } from "./GiveButton";
import type { IssueGroup } from "./groupIssues";
import { IssueMark } from "./IssueMarks";
import { IssueWork } from "./IssueWork";
import { useJiraStore } from "./jiraStore";
import { PersonMark } from "./PersonMark";
import { focusIssue } from "./places";
import { useIssueWork } from "./useIssueWork";
import { useRoving } from "./useRoving";

/**
 * The titles begin below each other, however long the keys are. Letters are a
 * little wider than the digits that `ch` stands for.
 */
const keyWidth = (groups: IssueGroup[]): string => {
  const lengths = groups.flatMap(({ rows }) => rows.map((r) => r.key.length));
  return `max(60px, ${(Math.max(0, ...lengths) * 1.05).toFixed(1)}ch)`;
};

export function IssueList({ groups }: { groups: IssueGroup[] }) {
  const { container, stop, onFocus, onKeyDown } = useRoving([
    groups.flatMap(({ rows }) => rows.map(({ key }) => key)),
  ]);

  return (
    <div
      ref={container}
      className="@container/issues min-h-0 min-w-0 flex-1 overflow-y-auto overscroll-contain pb-3"
      style={{ "--key-width": keyWidth(groups) } as CSSProperties}
      onFocus={onFocus}
      onKeyDown={onKeyDown}
    >
      {groups.map(({ status, rows }) => (
        <section key={`${status.category} ${status.name}`}>
          <h3 className="sticky top-0 z-10 flex h-8 items-center gap-[9px] border-b border-border/50 bg-[color-mix(in_oklab,var(--card)_60%,var(--background))] px-4 text-[12.5px] font-medium @max-[560px]/issues:px-3">
            <IssueMark
              kind="status"
              name={status.name}
              category={status.category}
              isNamedBeside
            />
            <span className="truncate">{status.name}</span>{" "}
            <span className="font-normal text-(--jira-dim) tabular-nums">
              {rows.length}
            </span>
          </h3>
          <ul>
            {rows.map((row) => (
              <Issue key={row.key} row={row} isStop={row.key === stop} />
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}

/** As wide in every row, so that what is there begins below each other. */
const END = "w-[clamp(132px,22cqw,262px)] shrink-0";
/** For a button there, over the one of the issue. */
const AT_END =
  "absolute top-1 left-[calc(100%-1rem-clamp(132px,22cqw,262px))] @max-[560px]/issues:right-3 @max-[560px]/issues:left-auto";

/** Looks itself whether it is chosen, so that the others are not drawn again. */
const Issue = memo(function Issue({
  row,
  isStop,
}: {
  row: JiraRow;
  /** Tab goes to this one. */
  isStop: boolean;
}) {
  const { key, title, priority, issueType } = row;
  const id = useId();
  const isSelected = useJiraStore((s) => s.selected === key);
  const work = useIssueWork(key);
  const hasTerminal = Boolean(work.start ?? work.terminal);
  const isGivable = canGive(row, null, hasTerminal);
  return (
    <li
      className={cn(
        // Its names for who hears them scroll along, and not the whole page.
        "group/issue relative flex h-9 border-b border-border/25 transition-colors duration-150",
        isSelected
          ? "bg-primary/13 shadow-[inset_2px_0_var(--primary)]"
          : "hover:bg-accent/40",
      )}
    >
      <button
        type="button"
        id={id}
        data-issue={key}
        tabIndex={isStop ? 0 : -1}
        aria-current={isSelected || undefined}
        className="flex min-w-0 flex-1 scroll-mt-8 items-center gap-2.5 px-4 text-left outline-none focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring/70 @max-[560px]/issues:px-3"
        onClick={({ currentTarget }) => {
          // WebKit gives the keyboard to no button that is clicked.
          focusIssue(currentTarget, currentTarget);
          void useJiraStore.getState().select(key);
        }}
      >
        <IssueMark kind="priority" name={priority} />{" "}
        <IssueMark kind="type" name={issueType} />{" "}
        <span
          translate="no"
          className="min-w-(--key-width) shrink-0 text-[12.5px] whitespace-nowrap text-muted-foreground tabular-nums"
        >
          {key}
        </span>{" "}
        <span title={title} className="min-w-0 flex-1 truncate">
          {title}
        </span>{" "}
        {hasTerminal && !row.mine && row.assignee ? (
          // The terminal has the place of the name.
          <PersonMark name={row.assignee} />
        ) : null}
        {isGivable || hasTerminal ? (
          // Free for the button that lies over it.
          <span className={cn(END, "@max-[560px]/issues:w-[26px]")} />
        ) : null}
        {row.mine || hasTerminal ? null : <Assignee name={row.assignee} />}
      </button>
      {isGivable && !isSelected ? (
        <GiveButton
          issueKey={key}
          describedBy={id}
          isStop={isStop}
          className={cn(AT_END, "@max-[560px]/issues:px-[6px]")}
        />
      ) : null}
      <IssueWork
        {...work}
        isStop={isStop}
        // Its text begins where the button above has its edge.
        className={cn(
          AT_END,
          "right-2 -ml-2 h-[26px] rounded-[6px] @max-[560px]/issues:ml-0 @max-[560px]/issues:w-[26px]",
        )}
      />
    </li>
  );
});

/** Who has it, on the issues of others. */
function Assignee({ name }: { name: string | null }) {
  const { t } = useTranslation();
  return (
    <span
      title={name ?? undefined}
      className={cn(
        END,
        "flex items-center gap-2 text-[12.5px] text-muted-foreground @max-[560px]/issues:w-auto",
      )}
    >
      {name ? <PersonMark name={name} isNamedBeside /> : null}
      <span className="truncate @max-[560px]/issues:sr-only">
        {name ?? t("jira.view.unassigned")}
      </span>
    </span>
  );
}
