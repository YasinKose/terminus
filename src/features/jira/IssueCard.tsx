import { memo, useId, type Ref } from "react";
import type { JiraRow } from "@/lib/tauri/jira";
import { cn } from "@/lib/utils/cn";
import { CardQuestion } from "./CardQuestion";
import { canGive, GiveButton } from "./GiveButton";
import { IssueMark } from "./IssueMarks";
import { IssueWork } from "./IssueWork";
import { canCarry, useJiraStore } from "./jiraStore";
import { PersonMark } from "./PersonMark";
import { focusIssue } from "./places";
import { useIssueWork } from "./useIssueWork";

const FACE = "block w-full px-[11px] pt-2.5 pb-[9px] text-left";
const WORK =
  "mx-[11px] mb-2.5 h-7 rounded-[6px] bg-surface-sunken text-[12px] *:px-2";

function Face({ row }: { row: JiraRow }) {
  const { key, title, priority, issueType, assignee } = row;
  return (
    <>
      <span className="mb-[5px] flex min-h-5 items-center gap-[7px] text-[12px] text-muted-foreground">
        <IssueMark kind="type" name={issueType} />{" "}
        <span translate="no" className="truncate tabular-nums">
          {key}
        </span>{" "}
        <IssueMark kind="priority" name={priority} />{" "}
        {assignee ? <PersonMark name={assignee} className="ml-auto" /> : null}
      </span>{" "}
      <span
        title={title}
        className="line-clamp-4 leading-[1.42] font-medium text-pretty break-words"
      >
        {title}
      </span>
    </>
  );
}

/** Looks itself whether it is chosen, so that the others are not drawn again. */
export const IssueCard = memo(function IssueCard({
  row,
  isStop,
  isCarried,
  isAsked,
}: {
  row: JiraRow;
  /** Tab goes to this one. */
  isStop: boolean;
  /** Only its place is here now. */
  isCarried: boolean;
  /** It stands in the column that it is to go to, if the user says so. */
  isAsked: boolean;
}) {
  const { key } = row;
  const id = useId();
  const isSelected = useJiraStore((s) => s.selected === key);
  const isLoose = useJiraStore((s) => canCarry(s, key));
  const work = useIssueWork(key);
  const hasTerminal = Boolean(work.start ?? work.terminal);
  const isGivable = canGive(row, null, hasTerminal);
  return (
    <li
      data-card={key}
      data-faded={isCarried || undefined}
      className={cn(
        "group/issue @container/card relative shrink-0 scroll-m-2.5 rounded-[8px] border bg-card shadow-[0_1px_2px_rgb(0_0_0/0.16)] has-[>[data-issue]:focus-visible]:ring-2 has-[>[data-issue]:focus-visible]:ring-ring/70 data-faded:opacity-35",
        isAsked || isSelected
          ? "border-primary"
          : "border-border/70 hover:border-[color-mix(in_oklab,var(--primary)_45%,var(--border))]",
        isLoose && "cursor-grab",
      )}
    >
      <button
        type="button"
        id={id}
        data-issue={key}
        tabIndex={isStop ? 0 : -1}
        aria-current={isSelected || undefined}
        className={cn(
          FACE,
          // The ring is around the whole card.
          "scroll-m-2.5 cursor-[inherit] outline-none",
        )}
        onClick={({ currentTarget }) => {
          // WebKit gives the keyboard to no button that is clicked.
          focusIssue(currentTarget, currentTarget);
          void useJiraStore.getState().select(key);
        }}
      >
        <Face row={row} />
      </button>
      {isGivable && !isSelected && !isAsked ? (
        <GiveButton
          issueKey={key}
          describedBy={id}
          isStop={isStop}
          // Over the sign of the person, who is always the user there.
          className="absolute top-[7px] right-[7px] @max-[250px]/card:px-[6px]"
        />
      ) : null}
      <IssueWork {...work} isStop={isStop} className={WORK} />
      {isAsked ? <CardQuestion row={row} /> : null}
    </li>
  );
});

/** The same card once more, for the eyes only: it follows the pointer. */
export function CarriedCard({
  ref,
  row,
  width,
}: {
  ref: Ref<HTMLDivElement>;
  row: JiraRow;
  width: number;
}) {
  const work = useIssueWork(row.key);
  return (
    <div
      ref={ref}
      data-carried
      aria-hidden
      inert
      style={{ width }}
      className="@container/card pointer-events-none fixed top-0 left-0 z-50 rotate-[1.6deg] rounded-[8px] border border-primary bg-card text-[13px] leading-[1.45] text-foreground opacity-95 shadow-[0_16px_34px_rgb(0_0_0/0.4)]"
    >
      <div className={FACE}>
        <Face row={row} />
      </div>
      <IssueWork {...work} isStop={false} className={WORK} />
    </div>
  );
}
