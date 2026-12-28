import { passKeyboardTo, useOverlays } from "@/components/ui/overlay-mark";
import { useProjectStore } from "@/features/projects/projectStore";
import { useUiStore } from "@/features/ui/uiStore";
import { whoHasKeyboard } from "@/lib/utils/keyboardPlace";
import { areFilesClosing, hidesTerminals, useEditorStore } from "./editorStore";
import { isInEditor } from "./keys";

type ShownFile = { tabId: string; focus: () => void };
type ShownTree = { focus: () => void };

let shown: ShownFile | null = null;
let shownTree: ShownTree | null = null;

type Wanted = {
  /** Null: the tree. */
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

/** How often the user has gone to the editor, by click, key, or command. */
let visits = 0;

export function noteVisit(): void {
  visits += 1;
}

/** Gives whether the user goes to the editor from now on, and stays there. */
export function watchEditor(): () => boolean {
  const before = visits;
  return () =>
    visits > before && (isInEditor(document.activeElement) || isOnItsWay());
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

/** Gives the keyboard to the tree as soon as it is shown. */
export function focusTree(): void {
  wanted = null;
  if (shownTree && !isAreaOff()) shownTree.focus();
  else want(null);
}

/**
 * Gives the keyboard to the chosen file as soon as it is shown: to its code, or
 * to the area when it has none. Without a file, the tree gets it.
 */
export function focusCode(): void {
  const tabId = chosenTab();
  if (!tabId) {
    focusTree();
    return;
  }
  wanted = null;
  const { tabs } = useEditorStore.getState();
  const isLoading = tabs.some(
    ({ id, phase }) => id === tabId && phase === "loading",
  );
  // Until the next drawing it can still be another file, or the last try.
  if (shown?.tabId === tabId && !isLoading && !isAreaOff()) shown.focus();
  else want(tabId);
}

/** Until there is code or a tree, the area has the keyboard. */
export function focusEditor(): void {
  noteVisit();
  focusArea();
  focusCode();
}

/** After a dialog or menu: where in the editor the user was, if it is there. */
export function focusAgain(): void {
  const { from } = useOverlays.getState();
  const wasInTree = from?.some((place) => place.matches("[data-editor-tree]"));
  focusArea();
  if (wasInTree && shownTree) focusTree();
  else focusCode();
}

/**
 * For a part of the area that can go while the keyboard is in it. Nobody would
 * have it then, and the next shortcut would mean a terminal. Gives what has to
 * run right before the part goes, so it can be the `ref` of that part.
 */
export function passOnFrom(part: Element | null): () => void {
  return () => {
    if (!part) return;
    // Also when a click has taken it from there and given it to nobody.
    if (!part.contains(whoHasKeyboard())) return;
    queueMicrotask(() => {
      if (whoHasKeyboard() === null && findArea()) focusEditor();
    });
  };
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
  if (wanted.tabId !== null && wanted.tabId !== chosenTab()) return false;
  return isStillFree(wanted) || isFreeBehind(wanted);
}

function giveKeyboard(): void {
  if (!wanted || isAreaOff()) return;
  const isForShown = wanted.tabId === shown?.tabId;
  const place = wanted.tabId === null ? shownTree : isForShown ? shown : null;
  if (!place) return;
  const before = wanted;
  wanted = null;
  if (isStillFree(before)) place.focus();
  else if (isFreeBehind(before)) passKeyboardTo(findArea());
}

/** For the area, once it is drawn or works again: a file can take a while. */
export function noteShownArea(): void {
  // After its file, if that is there already.
  queueMicrotask(() => {
    if (!wanted || !isOnItsWay()) return;
    if (isStillFree(wanted)) {
      const goOn = wanted.tabId === null ? focusTree : focusCode;
      focusArea();
      goOn();
    }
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

/** For the tree, as `noteShownFile`. */
export function noteShownTree(tree: ShownTree): () => void {
  shownTree = tree;
  queueMicrotask(giveKeyboard);
  return () => {
    if (shownTree === tree) shownTree = null;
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
export function isEditorMeant(): boolean {
  if (useUiStore.getState().previewed !== null) {
    // The user looks at that terminal, or has just picked it. Where they were
    // before says nothing then, only that they write in the editor beside it.
    return !hidesTerminals() && isInEditor(document.activeElement);
  }
  return isInEditor(whoHasKeyboard()) || hadKeyboard() || isOnItsWay();
}

/**
 * When a click on a button has taken the keyboard from the editor and nobody has
 * got it since, as in WebKit: where the user was gets it again.
 */
export function takeKeyboardBack(): void {
  const had = whoHasKeyboard();
  const isFree = document.activeElement === document.body;
  if (!isFree || !isInEditor(had) || !isEditorMeant()) return;
  if (had?.closest("[data-editor-tree]")) had.focus();
  else focusEditor();
}
