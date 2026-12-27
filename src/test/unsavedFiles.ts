import { replaceText, stateOf } from "@/features/editor/documents";
import { useEditorStore } from "@/features/editor/editorStore";
import type { EditorApi } from "@/lib/tauri/editor";

/** Every file can be read. Ends with `resetEditorForTests`. */
export function stubEditorApi(more: Partial<EditorApi> = {}): void {
  useEditorStore.getState().setApi({
    read: async (_, path) => ({
      path,
      text: `text of ${path}\n`,
      version: "v1",
      stamp: "s1",
      lineEnding: "lf",
      hasBom: false,
      byteSize: 10,
      readOnly: null,
    }),
    ...more,
  } as Partial<EditorApi> as EditorApi);
}

export const textOf = (tabId: string) => stateOf(tabId)?.doc.toString();

/** Writes at the end of an open file, as the user does it. */
export function writeMine(tabId: string): void {
  replaceText(tabId, `${textOf(tabId)}mine`, true);
  useEditorStore.getState().noteEdit(tabId, true);
}

/** Opens files, each with a text that is not saved. Gives their tabs. */
export async function openUnsaved(
  projectId: string,
  ...paths: string[]
): Promise<string[]> {
  const ids: string[] = [];
  for (const path of paths) {
    const { openFile } = useEditorStore.getState();
    await openFile({ projectId, root: `/${projectId}` }, path);
    const { id } = useEditorStore.getState().tabs.at(-1)!;
    writeMine(id);
    ids.push(id);
  }
  return ids;
}
