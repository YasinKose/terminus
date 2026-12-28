import type { KeyboardEvent, Ref } from "react";
import { useTranslation } from "react-i18next";
import {
  ArrowsClockwiseIcon,
  KanbanIcon,
  ListBulletsIcon,
  MagnifyingGlassIcon,
} from "@/components/icons";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import type { JiraTab } from "@/lib/tauri/jira";
import { cn } from "@/lib/utils/cn";
import { JiraButton } from "./JiraButton";
import { teamScope, useJiraStore } from "./jiraStore";

const TABS: JiraTab[] = ["assigned", "team"];

export const tabId = (tab: JiraTab) => `jira-tab-${tab}`;

export function Toolbar({
  searchRef,
  panelId,
}: {
  searchRef: Ref<HTMLInputElement>;
  /** Shows what the chosen tab stands for. */
  panelId: string;
}) {
  const { t } = useTranslation();
  const query = useJiraStore((s) => s.query);
  const board = useJiraStore((s) => s.board);
  const isAsking = useJiraStore((s) => Object.keys(s.pending).length > 0);
  const { setQuery, setBoard, refresh } = useJiraStore.getState();

  return (
    <div className="flex h-11 shrink-0 items-center gap-1 border-b border-border/50 pr-2.5 pl-4">
      <Tabs panelId={panelId} />
      <span className="min-w-1 flex-1" />
      <div className="relative min-w-20 flex-[0_1_220px]">
        <MagnifyingGlassIcon
          className="pointer-events-none absolute top-[7px] left-[9px] size-3.5 text-(--jira-dim)"
          aria-hidden
        />
        <input
          ref={searchRef}
          type="text"
          value={query}
          placeholder={t("jira.view.search")}
          aria-label={t("jira.view.searchLabel")}
          autoCapitalize="off"
          autoComplete="off"
          autoCorrect="off"
          spellCheck={false}
          className="block h-7 w-full rounded-[7px] border border-border/50 bg-surface-sunken pr-2.5 pl-[29px] outline-none transition-colors duration-150 placeholder:text-(--jira-dim) focus:border-primary"
          onChange={(event) => setQuery(event.target.value)}
        />
      </div>
      <JiraButton
        label={t("jira.view.list")}
        pressed={!board}
        onClick={() => setBoard(false)}
      >
        <ListBulletsIcon className="size-4" aria-hidden />
      </JiraButton>
      <JiraButton
        label={t("jira.view.board")}
        pressed={board}
        onClick={() => setBoard(true)}
      >
        <KanbanIcon className="size-4" aria-hidden />
      </JiraButton>
      <JiraButton
        label={t("jira.view.refresh")}
        onClick={() => void refresh(true)}
      >
        <ArrowsClockwiseIcon
          className={cn("size-4", isAsking && "animate-spin")}
          aria-hidden
        />
      </JiraButton>
    </div>
  );
}

function Tabs({ panelId }: { panelId: string }) {
  const { t } = useTranslation();
  const chosen = useJiraStore((s) => s.tab);
  const pages = useJiraStore((s) => s.pages);
  const scope = useJiraStore(teamScope);
  const { changeTab } = useJiraStore.getState();

  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    // There are two, so both keys go to the other one.
    const next = TABS.find((tab) => tab !== chosen) ?? chosen;
    event.preventDefault();
    void changeTab(next);
    document.getElementById(tabId(next))?.focus();
  };

  return (
    <div
      role="tablist"
      aria-label={t("jira.view.tabs")}
      className="flex shrink-0 gap-5"
      onKeyDown={onKeyDown}
    >
      {TABS.map((tab) => {
        const page = pages[tab]?.value;
        const isChosen = tab === chosen;
        const name = t(`jira.view.${tab}`);
        const button = (
          <button
            key={tab}
            type="button"
            role="tab"
            id={tabId(tab)}
            aria-selected={isChosen}
            aria-controls={isChosen ? panelId : undefined}
            tabIndex={isChosen ? 0 : -1}
            className={cn(
              "flex h-11 items-center gap-[7px] border-b-2 px-0.5 whitespace-nowrap outline-none transition-colors duration-150 focus-visible:text-foreground focus-visible:ring-2 focus-visible:ring-ring/60 focus-visible:ring-inset",
              isChosen
                ? "border-primary text-foreground"
                : "border-transparent text-muted-foreground hover:text-foreground",
            )}
            onClick={() => void changeTab(tab)}
          >
            <span
              data-name={name}
              // As wide as when it is chosen, so that nothing beside it moves.
              className={cn(
                "text-left after:invisible after:block after:h-0 after:overflow-hidden after:font-medium after:content-[attr(data-name)]",
                isChosen && "font-medium",
              )}
            >
              {name}
            </span>{" "}
            {page ? (
              <span className="font-normal text-(--jira-dim) tabular-nums">
                {page.rows.length}
                {page.more ? "+" : ""}
              </span>
            ) : null}
          </button>
        );
        if (tab === "assigned") return button;
        return (
          <Tooltip key={tab}>
            <TooltipTrigger asChild>{button}</TooltipTrigger>
            <TooltipContent side="bottom" sideOffset={4}>
              {t(`jira.view.teamOf.${scope}`)}
            </TooltipContent>
          </Tooltip>
        );
      })}
    </div>
  );
}
