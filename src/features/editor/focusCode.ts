import { useOverlays } from "@/components/ui/overlay-mark";
import { useProjectStore } from "@/features/projects/projectStore";
import { useEditorStore } from "./editorStore";
import { isInCode, isInEditor } from "./keys";

type ShownCode = { tabId: string; focus: () => void };

let shown: ShownCode | null = null;
/** Asked for before the file was there, and who had the keyboard then. */
let wanted: { tabId: string; from: Element | null } | null = null;

/** The tab that the panel below it is named after. */
export const tabElementId = (id: string) => `${id}-tab`;

export const focusTab = (id: string) =>
  document.getElementById(tabElementId(id))?.focus();

/** Without a file, or for one without code. */
export const focusArea = () =>
  document.querySelector<HTMLElement>("[data-editor]")?.focus();

/** The file that the user sees when the area is open. */
export function chosenTab(): string | null {
  const { activeProjectId } = useProjectStore.getState();
  const { selected } = useEditorStore.getState();
  return (activeProjectId && selected[activeProjectId]) || null;
}

/**
 * Gives the keyboard to the chosen file, as soon as its text is shown. False
 * when there is none, or when it is not on its way.
 */
export function focusCode(): boolean {
  const tabId = chosenTab();
  wanted = null;
  if (!tabId) return false;
  // Until the next drawing it can still be the text of another file.
  if (shown?.tabId === tabId) {
    shown.focus();
    return true;
  }
  wanted = { tabId, from: document.activeElement };
  const { tabs } = useEditorStore.getState();
  return tabs.some(({ id, phase }) => id === tabId && phase === "loading");
}

/** Without a file to write in, the area itself has the keyboard. */
export function focusEditor(): void {
  if (!focusCode()) focusArea();
}

function giveKeyboard(): void {
  if (!wanted || shown?.tabId !== wanted.tabId) return;
  const { from } = wanted;
  wanted = null;
  const now = document.activeElement ?? document.body;
  // Not when the user has gone somewhere else meanwhile.
  if (now === from || now === document.body) shown.focus();
}

/** For the view with the code. Gives a function that ends it. */
export function noteShownCode(code: ShownCode): () => void {
  shown = code;
  // While developing, React takes the first view away again at once.
  queueMicrotask(giveKeyboard);
  return () => {
    if (shown === code) shown = null;
  };
}

/**
 * Whether the code, or the area without a file, had the keyboard before the
 * open dialogs and menus.
 */
export function hadKeyboard(): boolean {
  const { from } = useOverlays.getState();
  return isInCode(from) || Boolean(from?.matches("[data-editor]"));
}

/** The keyboard is in the editor, or was before the palette was opened. */
export const isEditorMeant = (): boolean =>
  isInEditor(document.activeElement) ||
  isInEditor(useOverlays.getState().from);
