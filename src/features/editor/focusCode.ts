import { passKeyboardTo, useOverlays } from "@/components/ui/overlay-mark";
import { useProjectStore } from "@/features/projects/projectStore";
import { whoHasKeyboard } from "@/lib/utils/keyboardPlace";
import { useEditorStore } from "./editorStore";
import { isInEditor } from "./keys";

type ShownFile = { tabId: string; focus: () => void };

let shown: ShownFile | null = null;
/** Asked for before the file was there, and who had the keyboard then. */
let wanted: { tabId: string; from: Element | null } | null = null;

/** The tab that the panel below it is named after. */
export const tabElementId = (id: string) => `${id}-tab`;

export const focusTab = (id: string) =>
  document.getElementById(tabElementId(id))?.focus();

/** For a file without code, or when there is none. */
export function focusArea(): void {
  const area = document.querySelector<HTMLElement>("[data-editor]");
  if (!area) return;
  area.focus();
  passKeyboardTo(area);
}

/** The file that the user sees when the area is open. */
export function chosenTab(): string | null {
  const { activeProjectId } = useProjectStore.getState();
  const { selected } = useEditorStore.getState();
  return (activeProjectId && selected[activeProjectId]) || null;
}

/**
 * Gives the keyboard to the chosen file as soon as it is shown: to its code, or
 * to the area when it has none. False when no file is chosen.
 */
export function focusCode(): boolean {
  const tabId = chosenTab();
  wanted = null;
  if (!tabId) return false;
  const { tabs } = useEditorStore.getState();
  const isLoading = tabs.some(
    ({ id, phase }) => id === tabId && phase === "loading",
  );
  // Until the next drawing it can still be another file, or the last try.
  if (shown?.tabId === tabId && !isLoading) shown.focus();
  else wanted = { tabId, from: document.activeElement };
  return true;
}

/** Until there is code, and without any, the area has the keyboard. */
export function focusEditor(): void {
  focusArea();
  focusCode();
}

function giveKeyboard(): void {
  if (!wanted || shown?.tabId !== wanted.tabId) return;
  const { from } = wanted;
  wanted = null;
  const now = document.activeElement ?? document.body;
  // Not when the user has gone somewhere else meanwhile.
  if (now === from || now === document.body) shown.focus();
}

/** For what shows a file. Gives a function that ends it. */
export function noteShownFile(file: ShownFile): () => void {
  shown = file;
  // While developing, React takes the first view away again at once.
  queueMicrotask(giveKeyboard);
  return () => {
    if (shown === file) shown = null;
  };
}

/** Whether the editor had the keyboard before the open dialogs and menus. */
export function hadKeyboard(): boolean {
  const { from } = useOverlays.getState();
  return Boolean(
    from?.some((place) => place.isConnected && place.matches("[data-editor]")),
  );
}

/** The keyboard is in the editor, or was before the palette was opened. */
export const isEditorMeant = (): boolean =>
  isInEditor(whoHasKeyboard()) || hadKeyboard();
