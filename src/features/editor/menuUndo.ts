import type { Extension } from "@codemirror/state";
import { ViewPlugin, type Command } from "@codemirror/view";

/** Nobody chooses twice from a menu in that time. */
const ONE_COMMAND_MS = 50;

/**
 * Undo and redo from the menu of macOS, while the user is in the code. What
 * nobody stops, the web view does to the last typing on the page, wherever that
 * was: a commit message would be gone. It tells only the field in which that
 * typing was, so this listens on the whole page. Null: there is nothing to undo
 * in this code.
 */
export const menuUndo = (
  commands: { undo: Command; redo: Command } | null,
): Extension =>
  ViewPlugin.define((view) => {
    const page = view.dom.ownerDocument;
    let last = { type: "", at: 0 };
    const listen = (event: InputEvent) => {
      const isUndo = event.inputType === "historyUndo";
      if (!isUndo && event.inputType !== "historyRedo") return;
      if (!view.contentDOM.contains(page.activeElement)) return;
      event.preventDefault();
      if (!commands) return;
      // One command can undo the typing in several fields, with an event for each.
      const isSame =
        event.inputType === last.type &&
        performance.now() - last.at < ONE_COMMAND_MS;
      if (!isSame) (isUndo ? commands.undo : commands.redo)(view);
      last = { type: event.inputType, at: performance.now() };
    };
    page.addEventListener("beforeinput", listen, true);
    return {
      destroy: () => page.removeEventListener("beforeinput", listen, true),
    };
  });
