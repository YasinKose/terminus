import { useProjectStore } from "@/features/projects/projectStore";
import { useEditorStore } from "./editorStore";

type ShownCode = { tabId: string; focus: () => void };

let shown: ShownCode | null = null;
/** Asked for before the file was there, and who had the keyboard then. */
let wanted: { tabId: string; from: Element | null } | null = null;

/** Gives the keyboard to the chosen file, as soon as its text is shown. */
export function focusCode(): void {
  const { activeProjectId } = useProjectStore.getState();
  const { selected } = useEditorStore.getState();
  const tabId = activeProjectId && selected[activeProjectId];
  wanted = null;
  if (!tabId) return;
  // Until the next drawing it can still be the text of another file.
  if (shown?.tabId === tabId) shown.focus();
  else wanted = { tabId, from: document.activeElement };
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
