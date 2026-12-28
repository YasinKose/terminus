import { memo, useId } from "react";
import type { JiraRow, JiraStatus } from "@/lib/tauri/jira";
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

/** Work goes from the left to the right, unlike in the list. */
const CATEGORIES: JiraStatus["category"][] = ["new", "indeterminate", "done"];

/** The same issues in a column for each status. Nothing is moved by dragging. */
export function IssueBoard({ groups }: { groups: IssueGroup[] }) {
  const columns = CATEGORIES.flatMap((category) =>
    groups.filter(({ status }) => status.category === category),
  );
  const { container, stop, onFocus, onKeyDown } = useRoving(
    columns.map(({ rows }) => rows.map(({ key }) => key)),
  );

  return (
    <div
      ref={container}
      className="grid min-h-0 min-w-0 flex-1 auto-cols-[minmax(230px,340px)] grid-flow-col overflow-auto overscroll-contain px-1.5"
      onFocus={onFocus}
      onKeyDown={onKeyDown}
    >
      {columns.map(({ status, rows }) => (
        <section
          key={`${status.category} ${status.name}`}
          className="min-w-0 border-border/25 px-1.5 pb-3.5 not-first:border-l"
        >
          <h3 className="sticky top-0 z-10 flex h-10 items-center gap-2 bg-background px-1.5 font-medium">
            <IssueMark
              kind="status"
              name={status.name}
              category={status.category}
              isNamedBeside
            />
            <span className="truncate" title={status.name}>
              {status.name}
            </span>{" "}
            <span className="font-normal text-(--jira-dim) tabular-nums">
              {rows.length}
            </span>
          </h3>
          <ul>
            {rows.map((row) => (
              <Card key={row.key} row={row} isStop={row.key === stop} />
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}

const Card = memo(function Card({
  row,
  isStop,
}: {
  row: JiraRow;
  /** Tab goes to this one. */
  isStop: boolean;
}) {
  const { key, title, priority, issueType, assignee } = row;
  const id = useId();
  const isSelected = useJiraStore((s) => s.selected === key);
  const work = useIssueWork(key);
  const hasTerminal = Boolean(work.start ?? work.terminal);
  return (
    <li
      className={cn(
        "group/issue @container/card relative mb-[7px] rounded-[8px] border bg-card transition-colors duration-150",
        isSelected ? "border-primary" : "border-border/60 hover:border-border",
      )}
    >
      <button
        type="button"
        id={id}
        data-issue={key}
        tabIndex={isStop ? 0 : -1}
        aria-current={isSelected || undefined}
        className="block w-full scroll-m-10 rounded-[7px] px-[11px] pt-2.5 pb-[9px] text-left outline-none focus-visible:ring-2 focus-visible:ring-ring/70"
        onClick={({ currentTarget }) => {
          // WebKit gives the keyboard to no button that is clicked.
          focusIssue(currentTarget, currentTarget);
          void useJiraStore.getState().select(key);
        }}
      >
        <span
          title={title}
          className="line-clamp-4 leading-[1.4] text-pretty break-words"
        >
          {title}
        </span>{" "}
        <span className="mt-2 flex min-h-5 items-center gap-2 text-[12.5px] text-muted-foreground">
          <IssueMark kind="type" name={issueType} />{" "}
          <span translate="no" className="truncate">
            {key}
          </span>{" "}
          <IssueMark kind="priority" name={priority} />{" "}
          {assignee ? <PersonMark name={assignee} className="ml-auto" /> : null}
        </span>
      </button>
      {canGive(row, null, hasTerminal) && !isSelected ? (
        <GiveButton
          issueKey={key}
          describedBy={id}
          isStop={isStop}
          className="absolute right-1.5 bottom-1.5 @max-[250px]/card:px-[6px]"
        />
      ) : null}
      <IssueWork
        {...work}
        isStop={isStop}
        className="h-[30px] rounded-b-[7px] border-t border-border/50 *:px-[11px]"
      />
    </li>
  );
});
