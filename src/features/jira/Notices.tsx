import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { WarningIcon, XIcon } from "@/components/icons";
import type { ErrorPayload } from "@/lib/tauri/commands";
import { JiraButton } from "./JiraButton";
import { neededStep, useJiraStore } from "./jiraStore";
import { reasonOf } from "./reasonOf";
import { Reconnect } from "./Setup";

const SMALL = "h-[26px] rounded-[7px] px-2.5 text-[12.5px]";

/** What the user has to know about the issues below it. */
export function Notices() {
  const error = useJiraStore((s) => s.error);
  // That stands with the issue, which is all that could not be read.
  const isOfIssue = useJiraStore((s) => s.error === s.detailError);
  return (
    <>
      <Elsewhere />
      {error && !isOfIssue ? <Failure error={error} /> : null}
    </>
  );
}

/** Why it could not be read again, and what can be done about it. */
export function Failure({ error }: { error: ErrorPayload }) {
  const { t } = useTranslation();
  const refresh = useJiraStore((s) => s.refresh);
  // Those for the columns of the board can take long, and are of no use here.
  const isAsking = useJiraStore((s) =>
    Object.keys(s.pending).some((lane) => lane !== "statuses"),
  );
  const step = neededStep(error);
  return (
    <Notice>
      <p className="min-w-0 flex-1 basis-60 text-pretty break-words">
        {step ? t(`jira.lost.${step}`) : reasonOf(error, t)}
      </p>
      {step ? (
        <Reconnect step={step} className={SMALL} />
      ) : (
        <Button
          type="button"
          size="sm"
          variant="outline"
          className={SMALL}
          disabled={isAsking}
          onClick={() => void refresh(true)}
        >
          {t("common.actions.retry")}
        </Button>
      )}
    </Notice>
  );
}

/** The key could name another issue here, so nothing else is said about it. */
function Elsewhere() {
  const { t } = useTranslation();
  const elsewhere = useJiraStore((s) => s.elsewhere);
  const site = useJiraStore((s) => s.context?.site);
  const select = useJiraStore((s) => s.select);
  if (!elsewhere || !site) return null;
  return (
    <Notice>
      <p className="min-w-0 flex-1 text-pretty break-words">
        {t("jira.elsewhere", {
          key: elsewhere.key,
          site: hostOf(elsewhere.site),
          current: hostOf(site),
        })}
      </p>
      <JiraButton
        label={t("common.actions.close")}
        className="size-[26px]"
        onClick={() => void select(null)}
      >
        <XIcon className="size-3.5" aria-hidden />
      </JiraButton>
    </Notice>
  );
}

const hostOf = (site: string) => site.replace(/^https:\/\//, "");

function Notice({ children }: { children: ReactNode }) {
  return (
    <div
      role="alert"
      className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1.5 border-b border-status-warning/30 bg-status-warning/10 py-[5px] pr-2.5 pl-4"
    >
      <WarningIcon
        weight="fill"
        className="size-3.5 shrink-0 text-status-warning"
        aria-hidden
      />
      {children}
    </div>
  );
}
