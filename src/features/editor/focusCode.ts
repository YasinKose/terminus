import { passKeyboardTo, useOverlays } from "@/components/ui/overlay-mark";
import { useProjectStore } from "@/features/projects/projectStore";
import { whoHasKeyboard } from "@/lib/utils/keyboardPlace";
import { areFilesClosing, useEditorStore } from "./editorStore";
import { isInEditor } from "./keys";

type ShownFile = { tabId: string; focus: () => void };

let shown: ShownFile | null = null;

type Wanted = {
  /** Null: the area, as there is no file. */
  tabId: string | null;
  /** What had the focus then, and who had the keyboard last. */
  from: Element | null;
  last: Element | null;
};

/** What gets the keyboard as soon as it is there. */
let wanted: Wanted | null = null;

function want(tabId: string | null): void {
  wanted = { tabId, from: document.activeElement, last: whoHasKeyboard() };
}

/** The tab that the panel below it is named after. */
export const tabElementId = (id: string) => `${id}-tab`;

export const focusTab = (id: string) =>
  document.getElementById(tabElementId(id))?.focus();

const findArea = () => document.querySelector<HTMLElement>("[data-editor]");

/** Its files are being closed: nothing in it can get the keyboard. */
function isAreaOff(): boolean {
  const { activeProjectId } = useProjectStore.getState();
  return activeProjectId !== null && areFilesClosing(activeProjectId);
}

/** For a file without code, or when there is none. */
export function focusArea(): void {
  const area = findArea();
  if (!area || isAreaOff()) return;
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
  if (shown?.tabId === tabId && !isLoading && !isAreaOff()) shown.focus();
  else want(tabId);
  return true;
}

/** Until there is code, and without any, the area has the keyboard. */
export function focusEditor(): void {
  focusArea();
  // Without both, it is not drawn yet, or works again later.
  if (!focusCode() && (!findArea() || isAreaOff())) want(null);
}

/** The user goes somewhere else before it is there. */
export function forgetFocus(): void {
  wanted = null;
}

/** Not when the user has gone somewhere else meanwhile. */
function isStillFree({ from, last }: Wanted): boolean {
  const now = document.activeElement ?? document.body;
  if (now !== from && now !== document.body) return false;
  const who = whoHasKeyboard();
  return who === last || who === null;
}

/** Only a dialog or menu came since: behind it, the user is where they were. */
function isFreeBehind({ last }: Wanted): boolean {
  const { from } = useOverlays.getState();
  return from !== null && (from.length === 0 || from[0] === last);
}

/** The editor was opened to go there, and gets the keyboard when it can. */
function isOnItsWay(): boolean {
  if (!wanted || !useEditorStore.getState().isOpen) return false;
  if (wanted.tabId !== chosenTab()) return false;
  return isStillFree(wanted) || isFreeBehind(wanted);
}

function giveKeyboard(): void {
  if (!wanted || shown?.tabId !== wanted.tabId || isAreaOff()) return;
  const before = wanted;
  wanted = null;
  if (isStillFree(before)) shown.focus();
  else if (isFreeBehind(before)) passKeyboardTo(findArea());
}

/** For the area, once it is drawn or works again: a file can take a while. */
export function noteShownArea(): void {
  // After its file, if that is there already.
  queueMicrotask(() => {
    if (!wanted || !isOnItsWay()) return;
    if (isStillFree(wanted)) focusEditor();
    // Not now: the field of the palette would lose it.
    else passKeyboardTo(findArea());
  });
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

/**
 * The keyboard is in the editor, was there before the palette was opened, or is
 * about to go there.
 */
export const isEditorMeant = (): boolean =>
  isInEditor(whoHasKeyboard()) || hadKeyboard() || isOnItsWay();
