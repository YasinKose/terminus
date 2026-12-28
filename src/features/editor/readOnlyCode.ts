import { historyKeymap, redo, undo } from "@codemirror/commands";
import {
  Compartment,
  EditorState,
  type Extension,
  type StateCommand,
  type Transaction,
} from "@codemirror/state";
import { EditorView, keymap, type Command } from "@codemirror/view";
import { menuUndo } from "./menuUndo";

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

/** The web view would undo something else on the page: see `menuUndo`. */
const noKeyPasses = keymap.of(
  historyKeymap.map((binding) => ({ ...binding, run: () => true })),
);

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
  menuUndo(canGoBack ? { undo: undoLocked, redo: redoLocked } : null),
];
