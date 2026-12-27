import {
  history,
  isolateHistory,
  redo,
  undo,
  undoDepth,
} from "@codemirror/commands";
import { EditorState, StateEffect, Transaction } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TextFile } from "@/lib/tauri/editor";
import {
  attachView,
  differenceOf,
  differsFromBase,
  dropDocument,
  hasTaken,
  noteDifference,
  noteOutside,
  noteScroll,
  noteTaken,
  openDocument,
  outsideOf,
  replaceText,
  scrollOf,
  setBase,
  setState,
  stateOf,
} from "./documents";

function shown(tabId: string): EditorState {
  const state = stateOf(tabId);
  if (!state) throw new Error(`${tabId} is not open`);
  return state;
}

type Scroll = Parameters<typeof noteScroll>[1];

const textOf = (tabId: string) => shown(tabId).doc.toString();

/** As the user does it; gives whether the text differs from its base. */
function type(tabId: string, at: number, insert: string): boolean {
  const { state } = shown(tabId).update({
    changes: { from: at, insert },
    selection: { anchor: at + insert.length },
    userEvent: "input.type",
  });
  return setState(tabId, state);
}

function undoIn(tabId: string): { isDirty: boolean; didUndo: boolean } {
  let isDirty = false;
  const didUndo = undo({
    state: shown(tabId),
    dispatch: (change) => (isDirty = setState(tabId, change.state)),
  });
  return { isDirty, didUndo };
}

function fileWith(text: string): TextFile {
  return {
    path: "a.ts",
    text,
    version: "v2",
    stamp: "s2",
    lineEnding: "lf",
    hasBom: false,
    byteSize: text.length,
    readOnly: null,
  };
}

afterEach(() => {
  dropDocument("a");
  dropDocument("b");
});

describe("documents", () => {
  it("equals its base again after an undo", () => {
    openDocument("a", "one\ntwo");
    expect(type("a", 3, "!")).toBe(true);
    expect(textOf("a")).toBe("one!\ntwo");

    expect(undoIn("a")).toEqual({ isDirty: false, didUndo: true });
    expect(textOf("a")).toBe("one\ntwo");
  });

  it("gives back the text exactly as it was opened", () => {
    const text = "\n one\n\n two \rthree\n\n";
    openDocument("a", text);
    expect(textOf("a")).toBe(text);
    replaceText("a", `${text}\r\n`, true);
    expect(textOf("a")).toBe(`${text}\r\n`);
  });

  it("undoes a replaced text only when that was meant to be undone", () => {
    openDocument("a", "one");
    replaceText("a", "two", true);
    expect(textOf("a")).toBe("two");
    undoIn("a");
    expect(textOf("a")).toBe("one");

    openDocument("b", "one");
    replaceText("b", "two", false);
    expect(undoIn("b").didUndo).toBe(false);
    expect(textOf("b")).toBe("two");
  });

  it("undoes a replaced text apart from what was typed before it", () => {
    openDocument("a", "one");
    type("a", 3, "!");
    replaceText("a", "one!?", true);
    undoIn("a");
    expect(textOf("a")).toBe("one!");
    undoIn("a");
    expect(textOf("a")).toBe("one");
  });

  it("undoes what was typed also after a change from outside", () => {
    openDocument("a", "one\ntwo");
    type("a", 7, "!");
    replaceText("a", "zero\none\ntwo!", false);
    undoIn("a");
    expect(textOf("a")).toBe("zero\none\ntwo");
  });

  it("keeps the place of a cursor behind a change from outside", () => {
    openDocument("a", "one\ntwo\nthree");
    const { state } = shown("a").update({ selection: { anchor: 10 } });
    setState("a", state);

    replaceText("a", "one\nand a half\ntwo\nthree", false);

    const { head } = shown("a").selection.main;
    expect(textOf("a").slice(head)).toBe("ree");
  });

  it("keeps the place of a cursor between two changes from outside", () => {
    openDocument("a", "import a;\none\ntwo\nthree\nend();\n");
    const { state } = shown("a").update({
      selection: { anchor: "import a;\none\nt".length },
    });
    setState("a", state);
    const next = "import a;\nimport b;\none\ntwo\nthree\nstop();\n";
    replaceText("a", next, false);
    expect(textOf("a")).toBe(next);
    const { head } = shown("a").selection.main;
    expect(textOf("a").slice(head)).toMatch(/^wo\nthree/);
    expect(undoIn("a").didUndo).toBe(false);
  });

  it("undoes several changes at once", () => {
    const text = "import a;\none\ntwo\nthree\nend();\n";
    openDocument("a", text);
    replaceText("a", "import b;\none\ntwo\nthree\nstop();\n", true);
    undoIn("a");
    expect(textOf("a")).toBe(text);
  });

  it("takes the noted place along with a change of a tab that is not shown", () => {
    const lines = Array.from({ length: 50 }, (_, at) => `line ${at}\n`);
    openDocument("a", lines.join(""));
    const at = lines.slice(0, 20).join("").length;
    noteScroll("a", EditorView.scrollIntoView(at) as Scroll);
    replaceText("a", ["new\n", ...lines, "newer\n"].join(""), false);
    expect(textOf("a").slice(scrollOf("a")!.value.range.from)).toMatch(/^line 20\n/);
  });

  it.each([
    ["by the user", (view: EditorView) =>
      view.dispatch({ changes: { from: 0, to: view.state.doc.length } })],
    ["from outside", () => replaceText("a", "", false)],
  ])("does without a noted place when the text got shorter %s", (_, shorten) => {
    openDocument("a", "one\ntwo\nthree\n");
    noteScroll("a", EditorView.scrollIntoView(12) as Scroll);
    const view = new EditorView();
    view.setState(shown("a"));
    const detach = attachView("a", view);
    shorten(view);
    detach();
    replaceText("a", "four\n", false);
    expect(textOf("a")).toBe("four\n");
    expect(scrollOf("a")?.value.range.from ?? 0).toBeLessThanOrEqual(5);
    view.destroy();
  });

  // `replaceText` relies on it, and no documentation promises it. If this fails
  // after an update, a text that others change after "Take the other version"
  // needs another way into the step before it.
  it('relies on CodeMirror to join "input.type.compose" to the last step', () => {
    let state = EditorState.create({ doc: "mine", extensions: history() });
    const step = (insert: string, time: number, userEvent?: string) => {
      const annotations = [
        Transaction.time.of(time),
        isolateHistory.of("full"),
        ...(userEvent ? [Transaction.userEvent.of(userEvent)] : []),
      ];
      const changes = { from: 0, to: state.doc.length, insert };
      state = state.update({ changes, annotations }).state;
    };
    step("theirs", 1_000);
    state = state.update({ selection: { anchor: 3 } }).state;
    // Much later, and with the cursor somewhere else.
    step("newer", 900_000, "input.type.compose");
    expect(undoDepth(state)).toBe(1);
    const press = (key: typeof undo) =>
      key({ state, dispatch: (done) => (state = done.state) });
    press(undo);
    expect(state.doc.toString()).toBe("mine");
    press(redo);
    expect(state.doc.toString()).toBe("newer");
  });

  it("forgets that a text was taken when others change a later one", () => {
    openDocument("a", "one");
    type("a", 3, " mine");
    replaceText("a", "theirs", true);
    expect(hasTaken("a")).toBe(false);
    noteTaken("a");
    replaceText("a", "newer", false);
    expect(hasTaken("a")).toBe(true);
    type("a", 5, "!");
    expect(hasTaken("a")).toBe(true);
    // The same text counts, too.
    replaceText("a", "newer!", false);
    expect(hasTaken("a")).toBe(false);
  });

  it("gives every tab its own undo history", () => {
    openDocument("a", "a");
    openDocument("b", "b");
    type("a", 1, "1");
    expect(undoIn("b").didUndo).toBe(false);
    expect(textOf("a")).toBe("a1");
    expect(undoIn("a").didUndo).toBe(true);
    expect(textOf("a")).toBe("a");
  });

  it.each([
    ["with a history of their own", history()],
    ["without one", []],
  ])("keeps text and undo history under new extensions %s", (_, more) => {
    openDocument("a", "one", EditorState.tabSize.of(8));
    expect(shown("a").tabSize).toBe(8);
    type("a", 3, "!");

    // Twice, as when the language has been loaded.
    for (const size of [4, 2]) {
      const { state } = shown("a").update({
        effects: StateEffect.reconfigure.of([
          more,
          EditorState.tabSize.of(size),
        ]),
      });
      expect(setState("a", state)).toBe(true);
    }

    expect(shown("a").tabSize).toBe(2);
    expect(textOf("a")).toBe("one!");
    expect(undoIn("a")).toEqual({ isDirty: false, didUndo: true });
    expect(textOf("a")).toBe("one");
  });

  it("tells whether the text differs without a new state", () => {
    openDocument("a", "one");
    expect(differsFromBase("a")).toBe(false);
    replaceText("a", "two", true);
    expect(differsFromBase("a")).toBe(true);
    replaceText("a", "one", true);
    expect(differsFromBase("a")).toBe(false);
    expect(differsFromBase("nothing")).toBe(false);
  });

  it("compares with the new base", () => {
    openDocument("a", "one");
    type("a", 3, "!");
    expect(setBase("a", "one!")).toBe(false);
    expect(type("a", 4, "?")).toBe(true);
    expect(setBase("a", "other")).toBe(true);
    expect(textOf("a")).toBe("one!?");
  });

  it("goes through the view while the tab is on screen", () => {
    openDocument("a", "one");
    const opened = shown("a");
    const view = new EditorView({ state: opened });
    const detach = attachView("a", view);

    view.dispatch({ changes: { from: 3, insert: "!" } });
    expect(textOf("a")).toBe("one!");
    // An older state does not count: what is on screen does.
    expect(setState("a", opened)).toBe(true);
    expect(textOf("a")).toBe("one!");

    replaceText("a", "two", true);
    expect(view.state.doc.toString()).toBe("two");
    expect(setBase("a", "two")).toBe(false);

    detach();
    replaceText("a", "three", true);
    expect(view.state.doc.toString()).toBe("two");
    expect(textOf("a")).toBe("three");
    view.destroy();
  });

  it("does not listen to a view that another one has followed", () => {
    openDocument("a", "one");
    const first = new EditorView({ state: shown("a") });
    const second = new EditorView({ state: shown("a") });
    const detachFirst = attachView("a", first);
    attachView("a", second);
    second.dispatch({ changes: { from: 3, insert: "!" } });

    detachFirst();
    expect(textOf("a")).toBe("one!");
    replaceText("a", "two", true);
    expect(second.state.doc.toString()).toBe("two");
    first.destroy();
    second.destroy();
  });

  it("does not get its old text back when a view that was let go of loses the focus", async () => {
    const focusChanged = vi.fn();
    openDocument("a", "one", [
      EditorView.contentAttributes.of({ tabindex: "0" }),
      EditorView.updateListener.of((update) => {
        if (update.focusChanged) focusChanged(update.view.hasFocus);
      }),
    ]);
    const view = new EditorView({ state: shown("a"), parent: document.body });
    const detach = attachView("a", view);
    view.focus();
    await vi.waitFor(() => expect(focusChanged).toHaveBeenLastCalledWith(true));

    detach();
    replaceText("a", "from outside", false);
    setBase("a", "from outside");
    view.contentDOM.blur();
    await vi.waitFor(() => expect(focusChanged).toHaveBeenLastCalledWith(false));

    expect(textOf("a")).toBe("from outside");
    expect(differsFromBase("a")).toBe(false);
    attachView("a", view);
    expect(view.state.doc.toString()).toBe("from outside");
    view.destroy();
  });

  it("does not get its old text back from an older view", () => {
    openDocument("a", "one");
    const older = new EditorView({ state: shown("a") });
    const newer = new EditorView({ state: shown("a") });
    attachView("a", older);
    const detach = attachView("a", newer);
    newer.dispatch({ changes: { from: 3, insert: "!" } });
    detach();

    older.dispatch({ selection: { anchor: 1 } });
    expect(textOf("a")).toBe("one!");
    older.dispatch({ changes: { from: 3, insert: "?" } });
    expect(textOf("a")).toBe("one!");
    older.destroy();
    newer.destroy();
  });

  it("takes the text of the view that another one follows", () => {
    openDocument("a", "one");
    const first = new EditorView({ state: shown("a") });
    const second = new EditorView({ state: shown("a") });
    attachView("a", first);
    // No update, so no listener is told.
    first.setState(
      first.state.update({ changes: { from: 3, insert: "!" } }).state,
    );
    attachView("a", second);
    expect(second.state.doc.toString()).toBe("one!");
    expect(textOf("a")).toBe("one!");
    first.destroy();
    second.destroy();
  });

  it("has the last text when a change of the view brings another one", () => {
    // As when a listener of the view layer answers a key press with a change.
    const answer = EditorView.updateListener.of(({ view, state }) => {
      if (state.doc.toString() === "one!") {
        view.dispatch({ changes: { from: 4, insert: "?" } });
      }
    });
    openDocument("a", "one");
    const view = new EditorView({ state: shown("a") });
    // Now `answer` runs before the listener of `documents.ts`.
    view.dispatch({ effects: StateEffect.reconfigure.of(answer) });
    view.dispatch({ changes: { from: 3, insert: "!" } });
    expect(textOf("a")).toBe("one!?");
    view.destroy();
  });

  it("keeps the text from outside until it is taken away", () => {
    openDocument("a", "one");
    expect(outsideOf("a")).toBeNull();
    const file = fileWith("two");
    noteOutside("a", file);
    expect(outsideOf("a")).toBe(file);
    expect(textOf("a")).toBe("one");
    noteOutside("a", null);
    expect(outsideOf("a")).toBeNull();
  });

  it("keeps the version that is compared, also when a newer one comes", () => {
    openDocument("a", "one");
    expect(differenceOf("a")).toBeNull();
    const file = fileWith("two");
    noteOutside("a", file);
    noteDifference("a", file);
    noteOutside("a", fileWith("three"));
    expect(differenceOf("a")).toBe(file);
    noteDifference("a", null);
    expect(differenceOf("a")).toBeNull();
    expect(outsideOf("a")?.text).toBe("three");
  });

  it("does not bring a dropped tab back", () => {
    openDocument("a", "one");
    noteOutside("a", fileWith("two"));
    const state = shown("a");
    const view = new EditorView({ state });
    const detach = attachView("a", view);
    dropDocument("a");

    detach();
    replaceText("a", "two", true);
    noteOutside("a", fileWith("two"));
    noteDifference("a", fileWith("two"));
    expect(setState("a", state)).toBe(false);
    expect(setBase("a", "two")).toBe(false);
    attachView("a", view)();

    expect(stateOf("a")).toBeUndefined();
    expect(outsideOf("a")).toBeNull();
    expect(differenceOf("a")).toBeNull();
    view.destroy();
  });

  it("refuses the state of another tab", () => {
    openDocument("a", "one");
    openDocument("b", "two");
    expect(() => setState("a", shown("b"))).toThrow(/another tab/);
    const foreign = EditorState.create({ doc: "two" });
    expect(() => setState("a", foreign)).toThrow(/another tab/);
    expect(textOf("a")).toBe("one");
    expect(differsFromBase("a")).toBe(false);
  });
});

describe("one view for two tabs", () => {
  let view: EditorView;
  let detachA: () => void;

  /** What the view layer gives every state: nothing of `documents.ts`. */
  const show = (tabId: string) => {
    view.setState(shown(tabId));
    view.dispatch({
      effects: StateEffect.reconfigure.of(EditorState.tabSize.of(2)),
    });
  };
  const typeInView = (insert: string) =>
    view.dispatch({
      changes: { from: view.state.doc.length, insert },
      selection: { anchor: view.state.doc.length + insert.length },
    });

  beforeEach(() => {
    openDocument("a", "text of a");
    openDocument("b", "text of b");
    view = new EditorView();
    show("a");
    detachA = attachView("a", view);
    // Nobody has called `setState` for this.
    typeInView("!");
  });
  afterEach(() => view.destroy());

  function expectTwoTexts(): void {
    expect(textOf("a")).toBe("text of a!");
    expect(textOf("b")).toBe("text of b?");
    expect(differsFromBase("a")).toBe(true);
    expect(shown("a").selection.main.head).toBe("text of a!".length);
    undoIn("a");
    expect(textOf("a")).toBe("text of a");
    expect(textOf("b")).toBe("text of b?");
  }

  it.each<[string, () => void]>([
    [
      "lets go of the first one, then shows the second",
      () => {
        detachA();
        show("b");
        attachView("b", view);
      },
    ],
    [
      "lets go of the first one too late",
      () => {
        show("b");
        expect(textOf("a")).toBe("text of a!");
        detachA();
        attachView("b", view);
      },
    ],
    [
      "never lets go of the first one",
      () => {
        show("b");
        attachView("b", view);
      },
    ],
    [
      "is attached to the second one before it shows it",
      () => {
        attachView("b", view);
        expect(textOf("a")).toBe("text of a!");
        expect(textOf("b")).toBe("text of b");
        show("b");
      },
    ],
    [
      "lets go of the first one after all else",
      () => {
        show("b");
        attachView("b", view);
        detachA();
      },
    ],
  ])("keeps their texts apart when it %s", (_, change) => {
    change();
    typeInView("?");
    expectTwoTexts();
  });

  it("does not show a change of the tab that it has left", () => {
    show("b");
    replaceText("a", "new text of a", true);
    expect(view.state.doc.toString()).toBe("text of b");
    expect(textOf("a")).toBe("new text of a");
    expect(textOf("b")).toBe("text of b");
  });

  it("lets go of the first tab when it is attached to the second", () => {
    const old = shown("a");
    attachView("b", view);
    replaceText("a", "from outside", false);
    view.setState(old);
    expect(textOf("a")).toBe("from outside");
  });

  it.each<[string, () => void]>([
    ["is attached again", () => {}],
    ["shows it again before that", () => view.setState(shown("a"))],
  ])("has what changed while it was away when it %s", (_, change) => {
    detachA();
    replaceText("a", "from outside", false);
    change();
    attachView("a", view);
    expect(textOf("a")).toBe("from outside");
    expect(view.state.doc.toString()).toBe("from outside");
    expect(view.state.tabSize).toBe(2);
  });

  it("loses nothing that is typed before it is attached", () => {
    show("b");
    typeInView("?");
    attachView("b", view);
    expectTwoTexts();
  });

  it("stays with a tab that it shows again when the first end comes late", () => {
    show("b");
    attachView("b", view);
    show("a");
    attachView("a", view);
    detachA();
    typeInView("?");
    expect(textOf("a")).toBe("text of a!?");
    expect(textOf("b")).toBe("text of b");
  });
});
