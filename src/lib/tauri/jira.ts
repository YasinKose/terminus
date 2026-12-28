import { invoke } from "@tauri-apps/api/core";

export type JiraTab = "assigned" | "team";

/** Whose Jira it is; the `generation` is another one for another account. */
export type JiraContext = { site: string; generation: number };

/** A key alone could name an issue of another site. */
export type JiraTarget = { site: string; key: string };

export type JiraStatus = {
  name: string;
  category: "new" | "indeterminate" | "done";
};

export type JiraRef = { key: string; title: string };

export type JiraRow = JiraRef & {
  status: JiraStatus;
  priority: string | null;
  issueType: string | null;
  assignee: string | null;
  mine: boolean;
};

export type JiraPage = {
  rows: JiraRow[];
  /** There are more than were read. */
  more: boolean;
  /** Nothing was ever assigned to the user, so no project is known. */
  noProjects: boolean;
  /**
   * What the page of the team has: all issues of the active sprints, or the open
   * ones where Jira has no sprints. Null for the other page and without projects.
   */
  scope: "sprint" | "open" | null;
};

export type JiraComment = {
  author: string;
  /** Null when acli does not say it, as for the newest ones of very many. */
  created: string | null;
  body: string;
};

export type JiraIssue = Omit<JiraRow, "mine"> & {
  parent: JiraRef | null;
  reporter: string | null;
  updated: string | null;
  description: string;
  subtasks: (JiraRef & { status: JiraStatus })[];
  attachments: string[];
  comments: JiraComment[];
};

/**
 * Every `number` is higher than that of any earlier request, of whatever kind. A
 * newer one ends the request of its kind before it, which then fails with
 * `JIRA_CANCELLED`.
 */
export interface JiraApi {
  check(number: number): Promise<JiraContext>;
  /**
   * Fails with `JIRA_CONTEXT` when the account is another one by now. Rust
   * remembers for a while in which projects the user works; with `force`, for a
   * user who asks for the list, it looks again.
   */
  list(
    context: JiraContext,
    tab: JiraTab,
    force: boolean,
    number: number,
  ): Promise<JiraPage>;
  /** Fails as `list` does. */
  issue(context: JiraContext, key: string, number: number): Promise<JiraIssue>;
  /** Ends the request with this number, and all those before it. */
  cancel(through: number): Promise<void>;
}

export const tauriJiraApi: JiraApi = {
  check: (number) => invoke<JiraContext>("jira_check", { number }),
  list: (context, tab, force, number) =>
    invoke<JiraPage>("jira_list", { context, tab, force, number }),
  issue: (context, key, number) =>
    invoke<JiraIssue>("jira_issue", { context, key, number }),
  cancel: (through) => invoke<void>("jira_cancel", { through }),
};
