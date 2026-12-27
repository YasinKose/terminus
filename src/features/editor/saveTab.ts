import { toast } from "sonner";
import i18n from "@/i18n";
import { showTab } from "./editorActions";
import { fileName, hasUnsavedText, tabOf, useEditorStore } from "./editorStore";

/** Saves, and says why when nothing was written. */
export async function saveTab(
  id: string,
  { saysAlways = false } = {},
): Promise<boolean> {
  const before = tabOf(id);
  const isSaved = await useEditorStore.getState().save(id);
  const after = tabOf(id);
  if (isSaved || !after) return isSaved;

  // Each refused save notes anew what happened outside. An older note says
  // nothing about this one.
  const { outside, problem } = after;
  const reason =
    outside && outside !== before?.outside
      ? i18n.t(`editor.notSaved.${outside.kind}`)
      : problem;
  // More was typed meanwhile. The tab shows that already.
  if (!reason && !saysAlways) return false;
  toast.error(i18n.t("editor.notSaved.title", { name: fileName(after.path) }), {
    id: `${id}-save`,
    description: reason ?? i18n.t("editor.notSaved.meanwhile"),
  });
  return false;
}

/**
 * Saves one after the other, up to the first that fails, and shows that one.
 * After `signal`, nothing else is written or shown.
 */
export async function saveAll(
  ids: string[],
  signal?: AbortSignal,
): Promise<boolean> {
  for (const id of ids) {
    const tab = tabOf(id);
    // Closed or saved since.
    if (!tab || !hasUnsavedText(tab)) continue;
    const isSaved = await saveTab(id, { saysAlways: true });
    if (signal?.aborted) return false;
    if (isSaved || !tabOf(id)) continue;
    await showTab(id);
    return false;
  }
  return true;
}
