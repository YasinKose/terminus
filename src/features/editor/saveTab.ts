import { toast } from "sonner";
import i18n from "@/i18n";
import { fileName, useEditorStore } from "./editorStore";

const tabOf = (id: string) =>
  useEditorStore.getState().tabs.find((tab) => tab.id === id);

/** Saves, and says why when nothing was written. */
export async function saveTab(id: string): Promise<boolean> {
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
  if (!reason) return false;
  toast.error(i18n.t("editor.notSaved.title", { name: fileName(after.path) }), {
    id: `${id}-save`,
    description: reason,
  });
  return false;
}
