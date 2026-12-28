import type { JiraRow, JiraStatus } from "@/lib/tauri/jira";
import { statusId } from "./groupIssues";

/** Reading the statuses of a project takes seconds, so not of more than these. */
const MAX_PROJECTS = 5;
/** Work goes from the left to the right, unlike in the list. */
const CATEGORIES: JiraStatus["category"][] = ["new", "indeterminate", "done"];

export type BoardColumn = {
  id: string;
  status: JiraStatus;
  rows: JiraRow[];
};

/** Of an issue with this key. */
export const projectOf = (key: string): string => key.split("-")[0];

/** Of these issues, in their order. */
export const projectsOf = (rows: JiraRow[]): string[] => [
  ...new Set(rows.map(({ key }) => projectOf(key))),
];

/** Those of which the board reads the statuses. */
export const projectsToRead = (rows: JiraRow[]): string[] =>
  projectsOf(rows).slice(0, MAX_PROJECTS);

/**
 * One for each of the `statuses`, and for those that the issues have. Jira has an
 * order of its own, which acli does not tell; by their names they at least keep
 * their places.
 */
export function columnsOf(
  rows: JiraRow[],
  statuses: JiraStatus[],
  language: string,
): BoardColumn[] {
  const columns = new Map<string, BoardColumn>();
  const columnOf = (status: JiraStatus): BoardColumn => {
    const id = statusId(status);
    const column = columns.get(id) ?? { id, status, rows: [] };
    columns.set(id, column);
    return column;
  };
  statuses.forEach(columnOf);
  for (const row of rows) columnOf(row.status).rows.push(row);

  const { compare } = new Intl.Collator(language);
  const all = [...columns.values()].sort(
    (a, b) => compare(a.status.name, b.status.name) || (a.id < b.id ? -1 : 1),
  );
  return CATEGORIES.flatMap((category) =>
    all.filter(({ status }) => status.category === category),
  );
}

/** Whether a card can be put there. `known` are the statuses of its project. */
export const takes = (
  status: JiraStatus,
  row: JiraRow,
  known: JiraStatus[] | undefined,
): boolean =>
  row.status.name !== status.name &&
  (known ?? []).some((one) => statusId(one) === statusId(status));
