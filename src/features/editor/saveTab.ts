import { toast } from "sonner";
import i18n from "@/i18n";
import { showTab } from "./editorActions";
import {
  areFilesClosing,
  fileName,
  hasUnsavedText,
  tabOf,
  useEditorStore,
} from "./editorStore";

type SaveOptions = { saysAlways?: boolean; signal?: AbortSignal };

/** Saves, and says why when nothing was written. */
export async function saveTab(
  id: string,
  { saysAlways = false, signal }: SaveOptions = {},
): Promise<boolean> {
  const before = tabOf(id);
  if (!before) return false;
  if (await useEditorStore.getState().save(id, signal)) return true;
  // The user has given the text up: nobody may say that it is still here.
  if (areFilesClosing(before.projectId)) return false;

  // Gone with its text when it was closed meanwhile.
  const after = tabOf(id);
  const { outside, problem } = after ?? {};
  const isOutside = outside !== before.outside;
  // It was cancelled while it waited, so nothing was tried.
  if (signal?.aborted && !isOutside && problem === before.problem) return false;

  // Each refused save notes anew what happened outside. An older note says
  // nothing about this one.
  const reason =
    outside && isOutside
      ? i18n.t(`editor.notSaved.${outside.kind}`)
      : problem;
  // More was typed meanwhile. The tab shows that already.
  if (!reason && !saysAlways) return false;
  toast.error(i18n.t("editor.notSaved.title", { name: fileName(before.path) }), {
    id: `${id}-save`,
    description: reason ?? (after && i18n.t("editor.notSaved.meanwhile")),
  });
  return false;
}

/**
 * Saves one after the other, up to the first that fails, and shows that one. A
 * file that went while it was written has failed, as its text is nowhere. After
 * `signal`, nothing else is written or shown.
 */
export async function saveAll(
  ids: string[],
  signal?: AbortSignal,
): Promise<boolean> {
  for (const id of ids) {
    const tab = tabOf(id);
    // Closed or saved since.
    if (!tab || !hasUnsavedText(tab)) continue;
    const isSaved = await saveTab(id, { saysAlways: true, signal });
    if (signal?.aborted) return false;
    if (isSaved) continue;
    await showTab(id, signal);
    return false;
  }
  return true;
}
