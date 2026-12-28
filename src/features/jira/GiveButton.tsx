import { useTranslation } from "react-i18next";
import { PlayIcon } from "@/components/icons";
import type { JiraIssue, JiraRow } from "@/lib/tauri/jira";
import { cn } from "@/lib/utils/cn";
import { useJiraStore } from "./jiraStore";
import { focusIssue, issueElement } from "./places";

/**
 * Whether an issue can be given to Claude: it is the user's own and not
 * finished, neither in the lists nor in what was read of it. Whose it is, the
 * issue itself knows better, if it is known who the user is. One that a terminal
 * has already is only given again from there.
 */
export const canGive = (
  row: JiraRow | null,
  issue: JiraIssue | null = null,
  hasTerminal = false,
): boolean =>
  !hasTerminal &&
  (issue?.mine ?? row?.mine) === true &&
  [row, issue].every((one) => one?.status.category !== "done");

/**
 * In the place of an issue, after its own button and over its end, as no button
 * can be in another one. Seen while the pointer or the keyboard is there.
 */
export function GiveButton({
  issueKey,
  describedBy,
  isStop,
  className,
}: {
  issueKey: string;
  /** Says which issue it is, as all of them have the same name. */
  describedBy: string;
  /** Tab goes from the issue to this one. */
  isStop: boolean;
  className?: string;
}) {
  const { t } = useTranslation();
  return (
    <button
      type="button"
      tabIndex={isStop ? 0 : -1}
      aria-label={t("jira.give.give")}
      aria-describedby={describedBy}
      className={cn(
        "flex h-[26px] items-center gap-1.5 rounded-[6px] border border-border bg-card px-[9px] text-[12px]! whitespace-nowrap text-foreground opacity-0 outline-none transition-[opacity,background-color] duration-150 group-focus-within/issue:opacity-100 group-hover/issue:opacity-100 hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring/70",
        className,
      )}
      onClick={({ currentTarget }) => {
        const place = currentTarget.closest("li");
        // This button goes, and the box is not there before the issue is read.
        if (place) focusIssue(place, issueElement(place, issueKey));
        void useJiraStore.getState().give(issueKey);
      }}
    >
      <PlayIcon className="size-3" aria-hidden />
      <span className="@max-[560px]/issues:sr-only @max-[250px]/card:sr-only">
        {t("jira.give.give")}
      </span>
    </button>
  );
}
