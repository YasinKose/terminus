import type { CSSProperties } from "react";
import { useTranslation } from "react-i18next";
import type { JiraLink } from "@/features/sessions/sessionMemory";
import { useUiStore } from "@/features/ui/uiStore";
import { dropMenuKey } from "@/lib/utils/dropHeldKey";
import { IssueMark } from "./IssueMarks";
import { rowOf, useJiraStore } from "./jiraStore";

/*
 * Every terminal can have this in its header, which is named `header` for its
 * width. So nothing of the Jira view belongs in here.
 */

/**
 * The issue that a terminal works on. Opens it, also when no list has it; Jira is
 * asked nothing before that.
 */
export function IssueChip({ link: { site, key, title } }: { link: JiraLink }) {
  const { t } = useTranslation();
  const issueType = useJiraStore((s) => {
    if (s.context?.site !== site) return null;
    const read = s.detail?.value;
    const known = read?.key === key ? read : rowOf(s, key);
    return known?.issueType ?? null;
  });
  const name = t("jira.work.openIssue", { key, title });
  return (
    <button
      type="button"
      aria-label={name}
      title={name}
      className="flex h-6 min-w-(--chip-width) shrink-[4] items-center gap-1.5 overflow-hidden rounded-md bg-accent/70 px-2 text-left text-[12px]! whitespace-nowrap text-foreground outline-none transition-colors duration-150 hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring/35 focus-visible:ring-inset @max-[320px]/header:w-[26px] @max-[320px]/header:min-w-0 @max-[320px]/header:shrink-0 @max-[320px]/header:px-1.5"
      style={
        // The key can be read however long the names beside it are. Letters are
        // a little wider than the digits that `ch` stands for.
        {
          "--chip-width": `calc(${(key.length * 1.15).toFixed(1)}ch + 38px)`,
        } as CSSProperties
      }
      // A click would take the keyboard from the terminal before Jira is there,
      // which gives it back later.
      onMouseDown={(event) => event.preventDefault()}
      onKeyDown={dropMenuKey}
      onClick={(event) => {
        event.stopPropagation();
        useUiStore.getState().openJira({ site, key });
      }}
    >
      <IssueMark kind="type" name={issueType} />
      <span
        translate="no"
        className="shrink-0 tabular-nums @max-[320px]/header:hidden"
      >
        {key}
      </span>{" "}
      <span className="min-w-0 truncate text-muted-foreground @max-[320px]/header:hidden">
        {title}
      </span>
    </button>
  );
}
