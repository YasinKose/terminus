/** The project of Terminus for each project of Jira, by `folderKey`. */
export type JiraFolders = Record<string, string>;

/** The same project code can belong to something else on another site. */
export const folderKey = (site: string, project: string): string =>
  `${site.toLowerCase().replace(/\/+$/, "")}/${project}`;

/** The project of Jira that an issue belongs to. */
export const projectOf = (issueKey: string): string =>
  issueKey.slice(0, issueKey.lastIndexOf("-"));

/** What was saved, without what cannot be the id of a project. */
export function parseJiraFolders(saved: unknown): JiraFolders {
  if (!saved || typeof saved !== "object" || Array.isArray(saved)) return {};
  return Object.fromEntries(
    Object.entries(saved).filter(
      (entry): entry is [string, string] =>
        typeof entry[1] === "string" && entry[1] !== "",
    ),
  );
}
