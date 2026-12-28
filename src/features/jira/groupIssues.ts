import type { JiraRow, JiraStatus } from "@/lib/tauri/jira";

export type IssueGroup = { status: JiraStatus; rows: JiraRow[] };

/** What goes on comes first, and what is done last. */
const CATEGORIES: JiraStatus["category"][] = ["indeterminate", "new", "done"];

/**
 * Turkish has İ for i and I for ı, but a title can be English as well. Matching
 * in one of both keeps "iş" from being found in "Çıkış".
 */
const LOWER: ((text: string) => string)[] = [
  (text) => text.toLocaleLowerCase("tr"),
  (text) => text.toLowerCase(),
];

function matcher(query: string): (row: JiraRow) => boolean {
  const wanted = query.trim().normalize();
  const inTitle = LOWER.map((lower) => ({ lower, text: lower(wanted) }));
  const inKey = wanted.toLowerCase();
  return ({ key, title }) =>
    key.toLowerCase().includes(inKey) ||
    inTitle.some(({ lower, text }) => lower(title.normalize()).includes(text));
}

/** Two projects can use one name for something else. */
export const statusId = ({ category, name }: JiraStatus): string =>
  `${category} ${name}`;

/** Those that the search finds, in the order they came in. */
export const findIssues = (rows: JiraRow[], query: string): JiraRow[] =>
  rows.filter(matcher(query));

/** The issues that match, by status. The order they came in stays. */
export function groupIssues(rows: JiraRow[], query: string): IssueGroup[] {
  const groups = new Map<string, IssueGroup>();
  for (const row of findIssues(rows, query)) {
    const { status } = row;
    const id = statusId(status);
    const group = groups.get(id);
    if (group) group.rows.push(row);
    else groups.set(id, { status, rows: [row] });
  }
  return CATEGORIES.flatMap((category) =>
    [...groups.values()].filter(({ status }) => status.category === category),
  );
}

/** Statuses in the order of the groups. */
export function inOrder(statuses: JiraStatus[]): JiraStatus[] {
  return CATEGORIES.flatMap((category) =>
    statuses.filter((status) => status.category === category),
  );
}
