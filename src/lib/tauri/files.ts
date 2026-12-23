import { invoke } from "@tauri-apps/api/core";
import i18n from "@/i18n";
import { reportError } from "@/lib/errors";

/** "system" is the text editor of macOS; elsewhere the folder is shown. */
export const EDITORS = [
  "vscode",
  "cursor",
  "zed",
  "phpstorm",
  "webstorm",
  "system",
] as const;
export type EditorId = (typeof EDITORS)[number];

/** For each text the file that it names, seen from a terminal's folder. */
export function findFiles(
  sessionId: string,
  paths: string[],
): Promise<(string | null)[]> {
  return invoke("find_files", { sessionId, paths });
}

/** Shows a file in the user's editor; failures show a toast. */
export function openFile(place: {
  path: string;
  line?: number;
  column?: number;
}): void {
  invoke<void>("open_file", place).catch((error) => {
    reportError(i18n.t("errors.openFile"), error);
  });
}

/** Those that Terminus can ask to open a whole folder. */
export const FOLDER_EDITORS: readonly EditorId[] = ["vscode", "cursor", "zed"];

/** Shows the folder that a terminal is in; failures show a toast. */
export function openSessionFolder(sessionId: string, inEditor: boolean): void {
  invoke<void>("open_session_folder", { sessionId, inEditor }).catch(
    (error) => {
      reportError(i18n.t("errors.openFolder"), error);
    },
  );
}

/** What the user can choose from; the first one is used until then. */
export function listEditors(): Promise<EditorId[]> {
  return invoke("list_editors");
}
