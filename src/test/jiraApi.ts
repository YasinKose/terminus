import { vi } from "vitest";
import type { ErrorPayload } from "@/lib/tauri/commands";
import type {
  JiraApi,
  JiraContext,
  JiraIssue,
  JiraPage,
  JiraRow,
  JiraStatus,
} from "@/lib/tauri/jira";

export const SITE = "https://example.atlassian.net";
/** Of the session that a start gives. */
export const CLAUDE_ID = "0b9d6a52-6c1e-4a53-9d0a-0f0c6f4f1a01";
export const OTHER_SITE = "https://other.atlassian.net";

/** A new `generation` is another account, unless it is one from before. */
export const jiraContext = (
  generation = 1,
  site = SITE,
  account = generation,
): JiraContext => ({ site, generation, account });

/** What an issue can have there. The issues below have the first one. */
export const STATUSES: JiraStatus[] = [
  { name: "Open", category: "new" },
  { name: "In Review", category: "indeterminate" },
  { name: "Done", category: "done" },
];

export const jiraRow = (key: string, more: Partial<JiraRow> = {}): JiraRow => ({
  key,
  title: `Title of ${key}`,
  status: STATUSES[0],
  priority: "Medium",
  issueType: "Task",
  assignee: "Ada Example",
  mine: true,
  ...more,
});

export const jiraPage = (...keys: string[]): JiraPage => ({
  rows: keys.map((key) => jiraRow(key)),
  more: false,
  noProjects: false,
  scope: null,
});

/** The second tab of a Jira with sprints, or of one without them. */
export const teamPage = (
  scope: JiraPage["scope"],
  ...keys: string[]
): JiraPage => ({ ...jiraPage(...keys), scope });

export function jiraIssue(
  key: string,
  more: Partial<JiraIssue> = {},
): JiraIssue {
  return {
    ...jiraRow(key),
    mine: null,
    parent: null,
    reporter: null,
    updated: null,
    description: `Description of ${key}`,
    subtasks: [],
    attachments: [],
    comments: [],
    lacksComments: false,
    ...more,
  };
}

export const jiraError = (code: string): ErrorPayload => ({
  code,
  message: `acli said ${code}`,
  recoverable: true,
});

/** One account with a page for each tab, and every issue that is asked for. */
export function fakeJiraApi() {
  return {
    check: vi.fn<JiraApi["check"]>(async () => jiraContext()),
    list: vi.fn<JiraApi["list"]>(async (_context, tab) =>
      tab === "assigned"
        ? jiraPage("ABC-1", "ABC-2")
        : teamPage("sprint", "ABC-3"),
    ),
    issue: vi.fn<JiraApi["issue"]>(async (_context, key) => jiraIssue(key)),
    titles: vi.fn<JiraApi["titles"]>(async (_context, keys) =>
      keys.map((key) => ({ key, title: `Title of ${key}` })),
    ),
    statuses: vi.fn<JiraApi["statuses"]>(async () => STATUSES),
    move: vi.fn<JiraApi["move"]>(
      async (_context, _key, status) =>
        STATUSES.find(({ name }) => name === status)!,
    ),
    cancel: vi.fn<JiraApi["cancel"]>(async () => undefined),
    start: vi.fn<JiraApi["start"]>(async () => CLAUDE_ID),
  };
}
