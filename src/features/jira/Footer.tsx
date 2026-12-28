import { Fragment } from "react";
import { useTranslation } from "react-i18next";
import { detectDesktopPlatform } from "@/platform/detection";
import { isAskedSent, useJiraStore } from "./jiraStore";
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
  /** At the question of a card that stands in another column. */
  | "question"
  /** On a button or a tab, which has its own Enter. */
  | "button";

/** The keys that work now, and how old all of it is. */
export function Footer({
  place,
  covers,
  givesFromHere,
  hasIssues,
  canDrag,
  isCarrying,
}: {
  place: Place;
  /** The open issue is over the others. */
  covers: boolean;
  /** The keys of its box do something at this place. */
  givesFromHere: boolean;
  /** Some are in sight, or would be without the issue over them. */
  hasIssues: boolean;
  /** There is a card that can be put into another column. */
  canDrag: boolean;
  /** One is on its way there. */
  isCarrying: boolean;
}) {
  const { t } = useTranslation();
  const board = useJiraStore((s) => s.board);
  const hasDetail = useJiraStore((s) => s.selected !== null);
  /** Escape goes there first, unless it closes what the user is in. */
  const isAsked = useJiraStore((s) => s.asked !== null && !isAskedSent(s));
  const page = useJiraStore((s) => s.pages[s.tab]);
  // Over the others, only its own age counts.
  const issueAt = useJiraStore((s) => s.detail?.at);
  const at = covers ? issueAt : page?.at;

  const cancel = ["Esc", t("jira.keys.cancel")];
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
      ...(canDrag ? [[t("jira.keys.drag"), t("jira.keys.changeStatus")]] : []),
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
    question: isAsked ? [cancel] : [],
    button: [
      ...(hasIssues ? [move] : []),
      find,
      ["Esc", t(hasDetail ? "jira.keys.closeIssue" : "jira.keys.close")],
    ],
  };

  // Behind the issue, none of the others can be reached.
  const isOwn = place === "text" || place === "status";
  const ofPlace = covers && !isOwn ? keys.note : keys[place];
  const shown = isCarrying
    ? [cancel]
    : ofPlace.map((one) =>
        isAsked && !isOwn && one[0] === "Esc" ? cancel : one,
      );

  return (
    <footer className="flex h-7 shrink-0 items-center gap-4 overflow-hidden border-t border-border/50 bg-chrome px-4 text-[12px] whitespace-nowrap text-(--jira-dim)">
      <p
        data-testid="jira-hints"
        // What finds no room goes to another line, which is not seen, and is not cut.
        className="flex h-[1lh] min-w-0 flex-1 flex-wrap gap-x-4 gap-y-1 overflow-hidden"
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
