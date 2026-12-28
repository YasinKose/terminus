import { memo, type CSSProperties } from "react";
import { useTranslation } from "react-i18next";
import type { JiraRow } from "@/lib/tauri/jira";
import { cn } from "@/lib/utils/cn";
import type { IssueGroup } from "./groupIssues";
import { IssueMark } from "./IssueMarks";
import { useJiraStore } from "./jiraStore";
import { PersonMark } from "./PersonMark";
import { focusIssue } from "./places";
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
  const isSelected = useJiraStore((s) => s.selected === key);
  return (
    <li
      className={cn(
        // Its names for who hears them scroll along, and not the whole page.
        "relative flex h-9 border-b border-border/25 transition-colors duration-150",
        isSelected
          ? "bg-primary/13 shadow-[inset_2px_0_var(--primary)]"
          : "hover:bg-accent/40",
      )}
    >
      <button
        type="button"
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
        {row.mine ? null : <Assignee name={row.assignee} />}
      </button>
    </li>
  );
});

/** Who has it, on the issues of others. */
function Assignee({ name }: { name: string | null }) {
  const { t } = useTranslation();
  return (
    <span
      title={name ?? undefined}
      // As wide in every row, so that they begin below each other.
      className="flex w-[clamp(132px,22cqw,262px)] shrink-0 items-center gap-2 text-[12.5px] text-muted-foreground @max-[560px]/issues:w-auto"
    >
      {name ? <PersonMark name={name} isNamedBeside /> : null}
      <span className="truncate @max-[560px]/issues:sr-only">
        {name ?? t("jira.view.unassigned")}
      </span>
    </span>
  );
}
