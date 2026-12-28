import { Fragment } from "react";
import { useTranslation } from "react-i18next";
import { detectDesktopPlatform } from "@/platform/detection";
import { useJiraStore } from "./jiraStore";
import { giveKeys } from "./places";
import { useWhen } from "./When";

/** What the keys do from where the user is. */
export type Place =
  /** At the issues, or nowhere in particular. */
  | "issues"
  | "search"
  /** In the issue that is open. */
  | "beside"
  /** In what the user writes to Claude about it. */
  | "note"
  /** In the box that shows the whole text for Claude. */
  | "text"
  /** In the menu with the statuses of the issue. */
  | "status"
  /** On a button or a tab, which has its own Enter. */
  | "button";

/** The keys that work now, and how old all of it is. */
export function Footer({
  place,
  covers,
  givesFromHere,
  hasIssues,
}: {
  place: Place;
  /** The open issue is over the others. */
  covers: boolean;
  /** The keys of its box do something at this place. */
  givesFromHere: boolean;
  /** Some are in sight, or would be without the issue over them. */
  hasIssues: boolean;
}) {
  const { t } = useTranslation();
  const board = useJiraStore((s) => s.board);
  const hasDetail = useJiraStore((s) => s.selected !== null);
  const page = useJiraStore((s) => s.pages[s.tab]);
  // Over the others, only its own age counts.
  const issueAt = useJiraStore((s) => s.detail?.at);
  const at = covers ? issueAt : page?.at;

  const move = [board ? "↑↓←→" : "↑↓", t("jira.keys.move")];
  const find = ["/", t("jira.keys.search")];
  const isCopied = detectDesktopPlatform() === "windows";
  const give = givesFromHere
    ? [[giveKeys(), t(isCopied ? "jira.keys.copyText" : "jira.keys.give")]]
    : [];
  const leaveIssue = [
    "Esc",
    t(covers ? "jira.keys.back" : "jira.keys.closeIssue"),
  ];
  const keys: Record<Place, string[][]> = {
    issues: [
      ...(hasIssues ? [move, ["↵", t("jira.keys.open")]] : []),
      ...give,
      find,
      ["Esc", t(hasDetail ? "jira.keys.closeIssue" : "jira.keys.close")],
    ],
    search: [
      ...(hasIssues
        ? [
            ["↵", t("jira.keys.openFirst")],
            ["↓", t("jira.keys.toIssues")],
          ]
        : []),
      ["Esc", t("jira.keys.leaveSearch")],
    ],
    beside: [...give, find, leaveIssue],
    note: [...give, leaveIssue],
    text: [...give, ["Esc", t("jira.keys.leaveText")]],
    status: [
      ["↑↓", t("jira.keys.move")],
      ["↵", t("jira.keys.choose")],
      ["Esc", t("jira.keys.stepBack")],
    ],
    button: [
      ...(hasIssues ? [move] : []),
      find,
      ["Esc", t(hasDetail ? "jira.keys.closeIssue" : "jira.keys.close")],
    ],
  };

  // Behind the issue, none of the others can be reached.
  const isOwn = place === "text" || place === "status";
  const shown = covers && !isOwn ? keys.note : keys[place];

  return (
    <footer className="flex h-7 shrink-0 items-center gap-4 overflow-hidden border-t border-border/50 bg-chrome px-4 text-[12px] whitespace-nowrap text-(--jira-dim)">
      <p
        data-testid="jira-hints"
        className="flex min-w-0 flex-1 gap-4 overflow-hidden"
      >
        {shown.map(([key, does], index) => (
          <Fragment key={key}>
            {index > 0 ? " " : null}
            <span>
              <kbd className="mr-[2px] font-sans text-muted-foreground">
                {key}
              </kbd>{" "}
              {does}
            </span>
          </Fragment>
        ))}
      </p>
      {page?.value.more && !covers ? (
        <span>
          {t("jira.view.first", { limit: page.value.rows.length })}
        </span>
      ) : null}
      {at === undefined ? null : <ReadAt at={at} />}
    </footer>
  );
}

function ReadAt({ at }: { at: number }) {
  const { t } = useTranslation();
  return (
    <span className="tabular-nums">
      {t("jira.view.readAt", { when: useWhen(at) })}
    </span>
  );
}
