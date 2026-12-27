import { historyKeymap, redo, undo } from "@codemirror/commands";
import {
  Compartment,
  EditorState,
  type Extension,
  type StateCommand,
  type Transaction,
} from "@codemirror/state";
import {
  EditorView,
  keymap,
  ViewPlugin,
  type Command,
} from "@codemirror/view";

const lock = new Compartment();
const locked = EditorState.readOnly.of(true);

/** For this one command, the text can be changed. */
const unlocked =
  (command: StateCommand): Command =>
  (view) => {
    const opening = view.state.update({ effects: lock.reconfigure([]) });
    let done: Transaction | undefined;
    command({
      state: opening.state,
      dispatch: (transaction) => (done = transaction),
    });
    if (!done) return false;
    const closing = done.state.update({ effects: lock.reconfigure(locked) });
    // At once: nobody ever sees a view that is open.
    view.update([opening, done, closing]);
    return true;
  };

const undoLocked = unlocked(undo);
const redoLocked = unlocked(redo);
const instead = new Map<Command, Command>([
  [undo, undoLocked],
  [redo, redoLocked],
]);

/** Without the other keys of the history: they change a locked text, too. */
const wayBack = keymap.of(
  historyKeymap.flatMap((binding) => {
    const run = binding.run && instead.get(binding.run);
    return run ? [{ ...binding, run }] : [];
  }),
);

/**
 * What nobody stops, the web view does to the last typing on the page, wherever
 * that was: a commit message would be gone.
 */
const noKeyPasses = keymap.of(
  historyKeymap.map((binding) => ({ ...binding, run: () => true })),
);

/** Nobody chooses twice from a menu in that time. */
const ONE_COMMAND_MS = 50;

/**
 * The same for the menu of macOS. The web view tells only the field in which that
 * typing was, so this listens on the whole page while the user is in the code.
 */
const guardMenu = (canGoBack: boolean): Extension =>
  ViewPlugin.define((view) => {
    const page = view.dom.ownerDocument;
    let last = { type: "", at: 0 };
    const listen = (event: InputEvent) => {
      const isUndo = event.inputType === "historyUndo";
      if (!isUndo && event.inputType !== "historyRedo") return;
      if (!view.contentDOM.contains(page.activeElement)) return;
      event.preventDefault();
      if (!canGoBack) return;
      // One command can undo the typing in several fields, with an event for each.
      const isSame =
        event.inputType === last.type &&
        performance.now() - last.at < ONE_COMMAND_MS;
      if (!isSame) (isUndo ? undoLocked : redoLocked)(view);
      last = { type: event.inputType, at: performance.now() };
    };
    page.addEventListener("beforeinput", listen, true);
    return {
      destroy: () => page.removeEventListener("beforeinput", listen, true),
    };
  });

/**
 * Code that the user cannot change. `canGoBack`: they have taken a version that
 * they may not write, and undo, which CodeMirror refuses here, gives them their
 * own text back. Not to be used with `historyKeymap`.
 */
export const readOnlyCode = (canGoBack: boolean): Extension => [
  lock.of(locked),
  EditorView.editable.of(false),
  // One that cannot be changed would not get the keyboard at all.
  EditorView.contentAttributes.of({ tabindex: "0" }),
  canGoBack ? wayBack : [],
  noKeyPasses,
  guardMenu(canGoBack),
];
