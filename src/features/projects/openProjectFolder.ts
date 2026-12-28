import i18n from "@/i18n";
import { offerClaudeImport } from "@/features/claude/claudeImport";
import { goBehindJira } from "@/features/jira/goBehindJira";
import type { DialogApi } from "@/lib/tauri/dialog";
import { DEFAULT_PROJECT_COLOR, useProjectStore } from "./projectStore";

/** Lets the user choose a folder and opens it as a project. */
export async function openProjectFolder(dialogApi: DialogApi): Promise<void> {
  const path = await dialogApi.openDirectory({
    title: i18n.t("app.openProjectDialog"),
  });
  if (!path) return;
  const known = new Set(
    useProjectStore.getState().projects.map(({ id }) => id),
  );
  const project = await goBehindJira(() =>
    useProjectStore.getState().addProject({
      path,
      displayName: path.split(/[/\\]/).filter(Boolean).pop() ?? path,
      color: DEFAULT_PROJECT_COLOR,
    }),
  );
  if (known.has(project.id)) return;
  offerClaudeImport(project.id).catch((error) => {
    // The project is open; the button below the list asks again.
    console.warn("could not look for Claude sessions", error);
  });
}
