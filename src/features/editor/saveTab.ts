import { toast } from "sonner";
import i18n from "@/i18n";
import { showTab } from "./editorActions";
import {
  areFilesClosing,
  fileName,
  hasUnsavedText,
  isUndecided,
  readOnlyReason,
  tabOf,
  useEditorStore,
  type EditorTab,
  type SaveOptions,
} from "./editorStore";

/** Why the text is not on the disk, after a save that has begun with `before`. */
function reasonFor(before: EditorTab, after: EditorTab): string | null {
  const { outside, problem, difference } = after;
  if (problem) return problem;
  if (outside && outside !== before.outside) {
    return i18n.t(`editor.notSaved.${outside.kind}`);
  }
  if (difference) return i18n.t("editor.notSaved.inDifference");
  if (isUndecided(after)) return i18n.t("editor.notSaved.undecided");
  if (outside) return i18n.t("editor.notSaved.deleted");
  // Undo has brought it back.
  const reason = readOnlyReason(after);
  if (!reason || !hasUnsavedText(after)) return null;
  return i18n.t("editor.notSaved.readOnly", {
    reason: i18n.t(`editor.readOnly.${reason}`),
  });
}

/** Saves, and says why when nothing was written. */
export async function saveTab(
  id: string,
  {
    saysAlways = false,
    ...options
  }: SaveOptions & { saysAlways?: boolean } = {},
): Promise<boolean> {
  const before = tabOf(id);
  if (!before) return false;
  if (await useEditorStore.getState().save(id, options)) return true;
  // The user has given the text up: nobody may say that it is still here.
  if (areFilesClosing(before.projectId)) return false;

  // Gone with its text when it was closed meanwhile.
  const after = tabOf(id);
  const isNew =
    after !== undefined &&
    (after.outside !== before.outside || after.problem !== before.problem);
  // It was cancelled while it waited, so nothing was tried.
  if (options.signal?.aborted && !isNew) return false;

  const reason = after && reasonFor(before, after);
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
