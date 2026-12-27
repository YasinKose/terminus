import { history, isolateHistory } from "@codemirror/commands";
import {
  EditorState,
  Facet,
  StateEffect,
  Text,
  Transaction,
  type Extension,
} from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import type { TextFile } from "@/lib/tauri/editor";
import { changesTo } from "./textChanges";

/** Brings a view back to the place that `EditorView.scrollSnapshot` noted. */
type Scroll = ReturnType<EditorView["scrollSnapshot"]>;

/**
 * The text of the open files. It stays out of the store, and brings CodeMirror
 * along: import it only where the editor is loaded already.
 */
type OpenDocument = {
  tabId: string;
  /** The last one that was noted: ask `present`. */
  state: EditorState;
  /** One object for each time that a view was attached. */
  attached: { view: EditorView } | null;
  /** What the disk has. */
  base: Text;
  /** What somebody else wrote, until the user has decided about it. */
  outside: TextFile | null;
  /** The one of them that is shown beside the text of the user. */
  compared: TextFile | null;
  /**
   * What the user has taken from others instead of their own text, with what
   * others wrote since. While it is there, one undo leads to the own text.
   */
  taken: Text | null;
  /** Where the user was when another tab was shown, or none. */
  scroll: Scroll | null;
};

const documents = new Map<string, OpenDocument>();

/** Not `state.toText`: that would also break lines at a lone "\r". */
export const linesOf = (text: string) => Text.of(text.split("\n"));

/** The tab that a state is of. One view shows all tabs, one after the other. */
const tabIdOf = Facet.define<string, string | undefined>({
  combine: ([tabId]) => tabId,
});

/** Every state of a tab keeps these, whatever extensions it is given later. */
function ownExtensions(tabId: string): Extension {
  const own: Extension = [
    history(),
    tabIdOf.of(tabId),
    EditorView.updateListener.of(({ startState, view }) => {
      const document = documents.get(tabId);
      // Also called when only the focus changes. A view that was let go of may
      // still have an old text then, which must not replace a newer one.
      if (document && startState.doc.eq(document.state.doc)) {
        noteState(document, view.state);
      }
    }),
    EditorState.transactionExtender.of(({ effects }) =>
      effects.some((effect) => effect.is(StateEffect.reconfigure))
        ? { effects: StateEffect.appendConfig.of(own) }
        : null,
    ),
  ];
  return own;
}

const isStateOf = ({ tabId }: OpenDocument, state: EditorState) =>
  state.facet(tabIdOf) === tabId;

/** The text of another tab would be saved into this file. */
function noteState(document: OpenDocument, state: EditorState): void {
  if (isStateOf(document, state)) document.state = state;
}

/** What the attached view has, while it shows this document. */
function present(document: OpenDocument): EditorState {
  const { attached } = document;
  if (attached) noteState(document, attached.view.state);
  return document.state;
}

function detach(document: OpenDocument): void {
  present(document);
  document.attached = null;
}

const differs = (document: OpenDocument) =>
  !present(document).doc.eq(document.base);

/**
 * The state may get other extensions later (`StateEffect.reconfigure`). Its undo
 * history stays, also when they do not name it.
 */
export function openDocument(
  tabId: string,
  text: string,
  extensions: Extension = [],
): void {
  const doc = linesOf(text);
  const state = EditorState.create({
    doc,
    extensions: [ownExtensions(tabId), extensions],
  });
  documents.set(tabId, {
    tabId,
    state,
    attached: null,
    base: doc,
    outside: null,
    compared: null,
    taken: null,
    scroll: null,
  });
}

export function stateOf(tabId: string): EditorState | undefined {
  const document = documents.get(tabId);
  return document && present(document);
}

export function differsFromBase(tabId: string): boolean {
  const document = documents.get(tabId);
  return document !== undefined && differs(document);
}

/**
 * Notes a state that was made from the one of `stateOf`, and gives whether the
 * text differs from the base. Quick enough for every key. Not for the updates of
 * a view: they are noted already, so ask `differsFromBase` there. This one also
 * takes an old text.
 */
export function setState(tabId: string, state: EditorState): boolean {
  const document = documents.get(tabId);
  if (!document) return false;
  if (!isStateOf(document, state)) {
    throw new Error(`${tabId} was given the state of another tab`);
  }
  document.state = state;
  return differs(document);
}

/**
 * While a view shows the tab, its state is the one that counts. The function
 * that it gives ends that; so does attaching the view to another tab. It does
 * not matter whether the view shows the other tab before or after that.
 */
export function attachView(tabId: string, view: EditorView): () => void {
  const document = documents.get(tabId);
  if (!document) return () => {};
  for (const other of documents.values()) {
    if (other.attached?.view === view) detach(other);
  }
  const known = present(document);
  // It still shows the text from before a change that did not go through it.
  if (isStateOf(document, view.state) && !view.state.doc.eq(known.doc)) {
    view.setState(known);
  }
  const attached = { view };
  document.attached = attached;
  return () => {
    if (document.attached === attached) detach(document);
  };
}

const isAtEnd = ({ scrollTop, scrollHeight, clientHeight }: HTMLElement) =>
  scrollTop > Math.max(1, scrollHeight - clientHeight - 4);

/**
 * Changes only what differs, so that the cursor and the view keep their place.
 * While the text is the one that was taken, the change joins the step of that:
 * else undo would mix the own text with it. Not when the user gives up a taken
 * text that has become their own since: undo has to bring that one back.
 */
export function replaceText(
  tabId: string,
  text: string,
  undoable: boolean,
): void {
  const document = documents.get(tabId);
  if (!document) return;
  const state = present(document);
  const isTaken = document.taken?.eq(state.doc) ?? false;
  const changes = state.changes(
    changesTo(state.doc.toString(), text).map(({ insert, ...place }) => ({
      ...place,
      insert: linesOf(insert),
    })),
  );
  if (changes.empty) {
    if (!isTaken) document.taken = null;
    return;
  }
  const joins = isTaken && !(undoable && differs(document));
  const { scroll } = document;
  // It is from before the tab was shown: the text can have become shorter since.
  const isInText = scroll && scroll.value.range.to <= state.doc.length;
  const nextScroll = (isInText && scroll.map(changes)) || null;
  const view = document.attached?.view;
  const isShown = view?.state === state;
  const transaction = state.update({
    changes,
    // At its end, CodeMirror would follow what is added there.
    effects:
      isShown && isAtEnd(view.scrollDOM)
        ? view.scrollSnapshot().map(changes)
        : undefined,
    annotations: [
      Transaction.addToHistory.of(undoable || joins),
      isolateHistory.of("full"),
      // CodeMirror joins this event to the last step, whatever came between and
      // however long ago. There is no other way to ask for that, and nothing
      // promises it, so a test holds it.
      ...(joins ? [Transaction.userEvent.of("input.type.compose")] : []),
    ],
  });
  if (isShown) view.dispatch(transaction);
  else document.state = transaction.state;
  document.scroll = nextScroll;
  document.taken = joins ? transaction.newDoc : null;
}

/** The user has decided for the text of others, which is there now. */
export function noteTaken(tabId: string): void {
  const document = documents.get(tabId);
  if (document) document.taken = present(document).doc;
}

export const hasTaken = (tabId: string): boolean =>
  Boolean(documents.get(tabId)?.taken);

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

export function noteDifference(tabId: string, file: TextFile | null): void {
  const document = documents.get(tabId);
  if (document) document.compared = file;
}

export function differenceOf(tabId: string): TextFile | null {
  return documents.get(tabId)?.compared ?? null;
}

export function noteScroll(tabId: string, scroll: Scroll): void {
  const document = documents.get(tabId);
  if (document) document.scroll = scroll;
}

export function scrollOf(tabId: string): Scroll | null {
  return documents.get(tabId)?.scroll ?? null;
}

export function dropDocument(tabId: string): void {
  documents.delete(tabId);
}
