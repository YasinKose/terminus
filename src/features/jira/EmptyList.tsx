import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Spinner } from "@/components/Spinner";
import { Button } from "@/components/ui/button";
import type { JiraPage } from "@/lib/tauri/jira";
import { openWebUrl } from "@/lib/tauri/links";
import { teamScope, useJiraStore } from "./jiraStore";

/** Why no issue is there. A list that could not be read is not an empty one. */
export function EmptyList({
  page,
  isReading,
}: {
  page: JiraPage | null;
  isReading: boolean;
}) {
  const { t } = useTranslation();
  const tab = useJiraStore((s) => s.tab);
  const query = useJiraStore((s) => s.query.trim());
  const site = useJiraStore((s) => s.context?.site);
  const scope = useJiraStore(teamScope);
  const { changeTab } = useJiraStore.getState();

  if (!page) {
    return (
      <Message>
        {isReading ? (
          <span role="status" className="flex items-center gap-2">
            <Spinner />
            {t("jira.view.reading")}
          </span>
        ) : (
          t("jira.view.unread")
        )}
      </Message>
    );
  }
  if (page.rows.length > 0) {
    return <Message>{t("jira.view.noMatch", { query })}</Message>;
  }
  if (tab === "assigned") {
    return (
      <Message
        action={
          <Small onClick={() => void changeTab("team")}>
            {t(`jira.empty.toTeam.${scope}`)}
          </Small>
        }
      >
        {t("jira.empty.assigned")}
      </Message>
    );
  }
  if (!page.noProjects) {
    return (
      <Message>{t(`jira.empty.team.${page.scope ?? "sprint"}`)}</Message>
    );
  }
  return (
    <Message
      action={
        site ? (
          <Small onClick={() => openWebUrl(site)}>
            {t("jira.detail.open")}
          </Small>
        ) : null
      }
    >
      {t("jira.empty.noProjects")}
    </Message>
  );
}

function Message({
  children,
  action = null,
}: {
  children: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div className="flex min-w-0 flex-1 flex-col items-center gap-3 overflow-y-auto px-5 py-9 text-center text-muted-foreground">
      <p className="max-w-sm text-pretty [overflow-wrap:anywhere]">{children}</p>
      {action}
    </div>
  );
}

function Small({
  children,
  onClick,
}: {
  children: ReactNode;
  onClick: () => void;
}) {
  return (
    <Button
      type="button"
      size="sm"
      variant="outline"
      className="h-[29px] rounded-[7px] text-[13px]"
      onClick={onClick}
    >
      {children}
    </Button>
  );
}
