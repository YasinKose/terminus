import { invoke } from "@tauri-apps/api/core";

export type JiraTab = "assigned" | "team";

/** Whose Jira it is; the `generation` is another one after another account. */
export type JiraContext = {
  site: string;
  generation: number;
  /** The same one whenever this account is logged in, until the app quits. */
  account: number;
};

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
  /** Null while it is not known who the user is there. */
  mine: boolean | null;
  parent: JiraRef | null;
  reporter: string | null;
  updated: string | null;
  description: string;
  subtasks: (JiraRef & { status: JiraStatus })[];
  attachments: string[];
  comments: JiraComment[];
  /** Newer ones than these could not be read. */
  lacksComments: boolean;
};

/** What `JIRA_REFUSED` has in its details, and `JIRA_UNCONFIRMED` can have. */
export type JiraRefusal = {
  /** Of Jira, in the language of the user's account there. */
  sentence: string;
  /** The one that the issue has instead. Only after `JIRA_REFUSED`. */
  status: JiraStatus | null;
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
  /**
   * The titles of at most five issues, in the order of `keys`. One that Jira does
   * not have, or does not show to the user, is missing. Fails as `list` does.
   */
  titles(
    context: JiraContext,
    keys: string[],
    number: number,
  ): Promise<JiraRef[]>;
  /**
   * The statuses that issues of its project have, the last changed ones first:
   * acli cannot say which there are. Rust asks once for each project. Fails as
   * `list` does.
   */
  statuses(
    context: JiraContext,
    key: string,
    number: number,
  ): Promise<JiraStatus[]>;
  /**
   * Changes something in Jira, so only after the user has confirmed exactly this:
   * the issue gets the status with this name, one of those from `statuses`. Gives
   * the one that it then has in Jira. Rust sends it at most once.
   *
   * `cancel` does not end it, but then nobody looks whether it has worked. That is
   * not known after `JIRA_UNCONFIRMED`, and after `JIRA_PROCESS`. After any other
   * error nothing has changed:
   * - `JIRA_REFUSED`: Jira has said why, and the issue has another status.
   * - `JIRA_CONTEXT`: acli is logged in to another account by now.
   * - `JIRA_STATUS`: Rust sends no such name, for example one that begins with "-".
   * - `JIRA_BUSY`: another change still goes on.
   *
   * The details of `JIRA_REFUSED` are a `JiraRefusal`. `JIRA_UNCONFIRMED` has one,
   * too, when Jira gave a reason and only the issue could not be read.
   */
  move(
    context: JiraContext,
    key: string,
    status: string,
    number: number,
  ): Promise<JiraStatus>;
  /** Ends the request with this number, and all those before it. */
  cancel(through: number): Promise<void>;
  /**
   * Starts Claude with exactly this text in a terminal that was just opened in the
   * folder of the project. Gives the id of its session once it runs. That can
   * take more than ten minutes: in a folder that it does not know, Claude asks the
   * user first whether they trust it. `cancel` does not end that; closing the
   * terminal does. The terminal stays open whatever comes of it.
   *
   * After `JIRA_START_UNCONFIRMED` the command was typed, but Claude was not seen;
   * it can still come up. After `JIRA_PROCESS` nobody knows whether it was typed.
   * After any other error nothing was typed:
   * - `JIRA_START_INPUT`: the user has typed something there.
   * - `JIRA_START_BUSY`: it came to no prompt, or was closed or restarted.
   * - `JIRA_START_SHELL`: it has no sh, bash, zsh, or fish from 3.4 on.
   * - `JIRA_START_FOLDER`: it is not in the folder of the project.
   * - `JIRA_START_FILE`: the text could not be written to the disk.
   * - `JIRA_START_TEXT`: not a text that `prepare` calls valid.
   * - `JIRA_START_UNSUPPORTED`: on Windows.
   */
  start(
    sessionId: string,
    projectId: string,
    key: string,
    text: string,
  ): Promise<string>;
}

export const tauriJiraApi: JiraApi = {
  check: (number) => invoke<JiraContext>("jira_check", { number }),
  list: (context, tab, force, number) =>
    invoke<JiraPage>("jira_list", { context, tab, force, number }),
  issue: (context, key, number) =>
    invoke<JiraIssue>("jira_issue", { context, key, number }),
  titles: (context, keys, number) =>
    invoke<JiraRef[]>("jira_titles", { context, keys, number }),
  statuses: (context, key, number) =>
    invoke<JiraStatus[]>("jira_statuses", { context, key, number }),
  move: (context, key, status, number) =>
    invoke<JiraStatus>("jira_move", { context, key, status, number }),
  cancel: (through) => invoke<void>("jira_cancel", { through }),
  start: (sessionId, projectId, key, text) =>
    invoke<string>("jira_start", { sessionId, projectId, key, text }),
};
