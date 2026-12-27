import { history, undo } from "@codemirror/commands";
import { EditorState, StateEffect } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { afterEach, describe, expect, it } from "vitest";
import type { TextFile } from "@/lib/tauri/editor";
import {
  attachView,
  changeTo,
  dropDocument,
  noteOutside,
  openDocument,
  outsideOf,
  replaceText,
  setBase,
  setState,
  stateOf,
} from "./documents";

const HIGH = "\uD83D";

function shown(tabId: string): EditorState {
  const state = stateOf(tabId);
  if (!state) throw new Error(`${tabId} is not open`);
  return state;
}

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

describe("changeTo", () => {
  it("has nothing to do for the same text", () => {
    expect(changeTo("abc", "abc")).toBeNull();
  });

  it.each([
    ["one\ntwo\nthree", "one\n2\nthree", { from: 4, to: 7, insert: "2" }],
    ["ab", "axb", { from: 1, to: 1, insert: "x" }],
    ["aaa", "aa", { from: 2, to: 3, insert: "" }],
    ["aa", "aaa", { from: 2, to: 2, insert: "a" }],
    ["", "a", { from: 0, to: 0, insert: "a" }],
    ["a", "", { from: 0, to: 1, insert: "" }],
  ])("replaces only what differs: %j to %j", (now, next, change) => {
    expect(changeTo(now, next)).toEqual(change);
  });

  it("replaces both halves of an emoji", () => {
    // The first halves are the same here, the second ones below.
    expect(changeTo("a😀b", "a😁b")).toEqual({ from: 1, to: 3, insert: "😁" });
    expect("😀"[1]).toBe("🨀"[1]);
    expect(changeTo("a😀b", "a🨀b")).toEqual({ from: 1, to: 3, insert: "🨀" });
  });

  it("does not leave half of an emoji that is added to the same one", () => {
    const change = changeTo("😀", "😀😀");
    expect(change).toEqual({ from: 2, to: 2, insert: "😀" });
    expect(change?.insert.endsWith(HIGH)).toBe(false);
  });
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

  it("gives every tab its own undo history", () => {
    openDocument("a", "a");
    openDocument("b", "b");
    type("a", 1, "1");
    expect(undoIn("b").didUndo).toBe(false);
    expect(textOf("a")).toBe("a1");
    expect(undoIn("a").didUndo).toBe(true);
    expect(textOf("a")).toBe("a");
  });

  it("keeps text and undo history when the view layer sets its extensions", () => {
    openDocument("a", "one", EditorState.tabSize.of(8));
    expect(shown("a").tabSize).toBe(8);
    type("a", 3, "!");

    const { state } = shown("a").update({
      effects: StateEffect.reconfigure.of([
        history(),
        EditorState.tabSize.of(2),
      ]),
    });
    expect(setState("a", state)).toBe(true);

    expect(shown("a").tabSize).toBe(2);
    expect(textOf("a")).toBe("one!");
    expect(undoIn("a")).toEqual({ isDirty: false, didUndo: true });
    expect(textOf("a")).toBe("one");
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
    const view = new EditorView({ state: shown("a") });
    const detach = attachView("a", view);

    view.dispatch({ changes: { from: 3, insert: "!" } });
    expect(textOf("a")).toBe("one!");
    // An older state does not count: what is on screen does.
    expect(setState("a", EditorState.create({ doc: "one" }))).toBe(true);
    expect(textOf("a")).toBe("one!");

    replaceText("a", "two", true);
    expect(view.state.doc.toString()).toBe("two");
    expect(setBase("a", "two")).toBe(false);

    detach();
    view.dispatch({ changes: { from: 0, insert: "not here " } });
    expect(textOf("a")).toBe("two");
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
    first.destroy();
    second.destroy();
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
    expect(setState("a", state)).toBe(false);
    expect(setBase("a", "two")).toBe(false);
    attachView("a", view)();

    expect(stateOf("a")).toBeUndefined();
    expect(outsideOf("a")).toBeNull();
    view.destroy();
  });
});
