import type { Ref } from "react";
import { useTranslation } from "react-i18next";
import { FolderSimpleIcon } from "@/components/icons";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useProjectStore } from "@/features/projects/projectStore";
import { useSettingsStore } from "@/features/settings/settingsStore";
import { reportError } from "@/lib/errors";
import type { ProjectRecord } from "@/lib/tauri/contracts";
import { cn } from "@/lib/utils/cn";
import { folderKey, projectOf } from "./folders";
import { useJiraStore } from "./jiraStore";

/**
 * Beside the button that starts. Its font needs the `!`: that of every
 * button and field comes from around it, by a rule in `index.css`.
 */
export const QUIET =
  "h-7 gap-1.5 rounded-[7px] px-[9px] text-[12.5px]! text-muted-foreground hover:bg-accent hover:text-foreground";

/** Where Claude is to work, null until the user has chosen what is still there. */
export function useFolder(
  issueKey: string,
  chosenId: string | null,
): ProjectRecord | null {
  const site = useJiraStore((s) => s.context?.site ?? "");
  const known = useSettingsStore(
    (s) => s.jiraFolders[folderKey(site, projectOf(issueKey))],
  );
  const projects = useProjectStore((s) => s.projects);
  const find = (wanted: string | null | undefined) =>
    projects.find(({ id }) => id === wanted);
  return find(chosenId) ?? find(known) ?? null;
}

/** Keeps a chosen folder for the other issues of the same Jira project. */
export function useRememberFolder(
  issueKey: string,
): (projectId: string) => void {
  const { t } = useTranslation();
  return (projectId) => {
    const site = useJiraStore.getState().context?.site;
    if (!site) return;
    useSettingsStore
      .getState()
      .setJiraFolder(site, projectOf(issueKey), projectId)
      .catch((error) => reportError(t("errors.savePreference"), error));
  };
}

export function FolderChoice({
  ref,
  projects,
  chosen,
  onChoose,
}: {
  ref: Ref<HTMLButtonElement>;
  projects: ProjectRecord[];
  chosen: ProjectRecord | null;
  onChoose: (projectId: string) => void;
}) {
  const { t } = useTranslation();
  const isTwice = ({ displayName }: ProjectRecord) =>
    projects.filter((one) => one.displayName === displayName).length > 1;
  return (
    <Select
      value={chosen?.id ?? ""}
      disabled={projects.length === 0}
      onValueChange={(id) => {
        if (id) onChoose(id);
      }}
    >
      <SelectTrigger
        ref={ref}
        aria-label={t("jira.give.folder")}
        title={chosen?.canonicalPath}
        className={cn(
          QUIET,
          "min-w-0 border-transparent shadow-none data-[size=default]:h-7 dark:bg-transparent dark:hover:bg-accent [&>svg:last-child]:size-3",
          // Nothing starts before it is chosen.
          !chosen &&
            projects.length > 0 &&
            "border-primary/60 text-foreground data-[placeholder]:text-foreground",
        )}
      >
        <FolderSimpleIcon className="size-3.5" aria-hidden />
        <SelectValue
          placeholder={t(
            projects.length > 0 ? "jira.give.chooseFolder" : "jira.give.noFolder",
          )}
        >
          {chosen?.displayName}
        </SelectValue>
      </SelectTrigger>
      <SelectContent
        position="popper"
        side="top"
        align="start"
        className="max-h-64 max-w-80"
      >
        {projects.map((project) => (
          <SelectItem
            key={project.id}
            value={project.id}
            title={project.canonicalPath}
            className="text-[13px]"
          >
            {project.displayName}
            {isTwice(project) ? (
              <span className="ml-1.5 text-[12px] text-muted-foreground">
                {project.canonicalPath}
              </span>
            ) : null}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
