import { history, isolateHistory } from "@codemirror/commands";
import {
  EditorState,
  Text,
  Transaction,
  type Extension,
} from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import type { TextFile } from "@/lib/tauri/editor";

/**
 * The text of the open files. It stays out of the store, and brings CodeMirror
 * along: import it only where the editor is loaded already.
 */
type OpenDocument = {
  /** Not the present one while a view shows it. */
  state: EditorState;
  view: EditorView | null;
  /** What the disk has. */
  base: Text;
  /** What somebody else wrote, until the user has decided about it. */
  outside: TextFile | null;
};

const documents = new Map<string, OpenDocument>();

/** Not `state.toText`: that would also break lines at a lone "\r". */
const linesOf = (text: string) => Text.of(text.split("\n"));

const present = ({ view, state }: OpenDocument) => view?.state ?? state;

const differs = (document: OpenDocument) =>
  !present(document).doc.eq(document.base);

const isHighSurrogate = (unit: number) => unit >= 0xd800 && unit <= 0xdbff;
const isLowSurrogate = (unit: number) => unit >= 0xdc00 && unit <= 0xdfff;

/** The one piece that differs, never half a character; null for the same text. */
export function changeTo(
  now: string,
  next: string,
): { from: number; to: number; insert: string } | null {
  if (now === next) return null;
  const shorter = Math.min(now.length, next.length);
  let from = 0;
  while (from < shorter && now.charCodeAt(from) === next.charCodeAt(from)) {
    from += 1;
  }
  if (from > 0 && isHighSurrogate(now.charCodeAt(from - 1))) from -= 1;

  let to = now.length;
  let end = next.length;
  while (
    to > from &&
    end > from &&
    now.charCodeAt(to - 1) === next.charCodeAt(end - 1)
  ) {
    to -= 1;
    end -= 1;
  }
  if (to < now.length && isLowSurrogate(now.charCodeAt(to))) {
    to += 1;
    end += 1;
  }
  return { from, to, insert: next.slice(from, end) };
}

/**
 * Who gives the state other extensions later (`StateEffect.reconfigure`) has to
 * name `history()` among them. Without it the undo history is gone.
 */
export function openDocument(
  tabId: string,
  text: string,
  extensions: Extension = [],
): void {
  const doc = linesOf(text);
  const state = EditorState.create({
    doc,
    extensions: [history(), extensions],
  });
  documents.set(tabId, { state, view: null, base: doc, outside: null });
}

export function stateOf(tabId: string): EditorState | undefined {
  const document = documents.get(tabId);
  return document && present(document);
}

/** Gives whether the text differs from the base. Quick enough for every key. */
export function setState(tabId: string, state: EditorState): boolean {
  const document = documents.get(tabId);
  if (!document) return false;
  document.state = state;
  return differs(document);
}

/**
 * While a view shows the tab, its state is the one that counts. The function
 * that it gives has to be called before the view shows another tab.
 */
export function attachView(tabId: string, view: EditorView): () => void {
  const document = documents.get(tabId);
  if (!document) return () => {};
  document.view = view;
  return () => {
    if (document.view !== view) return;
    document.state = view.state;
    document.view = null;
  };
}

/** Changes only what differs, so that the cursor keeps its place. */
export function replaceText(
  tabId: string,
  text: string,
  undoable: boolean,
): void {
  const document = documents.get(tabId);
  if (!document) return;
  const state = present(document);
  const change = changeTo(state.doc.toString(), text);
  if (!change) return;
  const transaction = state.update({
    changes: { ...change, insert: linesOf(change.insert) },
    annotations: [
      Transaction.addToHistory.of(undoable),
      isolateHistory.of("full"),
    ],
  });
  if (document.view) document.view.dispatch(transaction);
  else document.state = transaction.state;
}

/** Notes what the disk has now, and gives whether the text differs from it. */
export function setBase(tabId: string, text: string): boolean {
  const document = documents.get(tabId);
  if (!document) return false;
  const { doc } = present(document);
  const base = linesOf(text);
  // The same pieces as in the text are compared at once.
  document.base = base.eq(doc) ? doc : base;
  return differs(document);
}

export function noteOutside(tabId: string, file: TextFile | null): void {
  const document = documents.get(tabId);
  if (document) document.outside = file;
}

export function outsideOf(tabId: string): TextFile | null {
  return documents.get(tabId)?.outside ?? null;
}

export function dropDocument(tabId: string): void {
  documents.delete(tabId);
}
