import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OverlayMark, useOverlays } from "@/components/ui/overlay-mark";
import {
  resetEditorForTests,
  useEditorStore,
} from "@/features/editor/editorStore";
import {
  hadKeyboard,
  noteShownFile,
  noteShownTree,
} from "@/features/editor/focusCode";
import { createTerminalLeaf } from "@/features/panes/model";
import { useProjectStore } from "@/features/projects/projectStore";
import { useUiStore } from "@/features/ui/uiStore";
import { useWorkspaceStore } from "@/features/workspaces/workspaceStore";
import { stubTerminal } from "@/test/terminalRuntime";
import { resetDefaultTerminalRuntimeRegistryForTests } from "./runtime";
import { useKeyboardHome } from "./useKeyboardHome";

const focus = vi.fn();

function Shell({ dialogs }: { dialogs: number }) {
  useKeyboardHome();
  return (
    <>
      <input />
      {Array.from({ length: dialogs }, (_, index) => (
        <OverlayMark key={index} />
      ))}
    </>
  );
}

beforeEach(() => {
  vi.useFakeTimers();
  focus.mockClear();
  useWorkspaceStore.setState({
    activeWorkspaceId: "w",
    workspaces: [
      {
        id: "w",
        projectId: "p",
        name: "main",
        rootJson: JSON.stringify(createTerminalLeaf("t")),
        activePaneId: "t",
        position: 0,
        initialized: true,
        createdAt: 1,
        updatedAt: 1,
      },
    ],
  });
  stubTerminal("t", focus);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  resetDefaultTerminalRuntimeRegistryForTests();
  useWorkspaceStore.setState({ workspaces: [], activeWorkspaceId: null });
  expect(useOverlays.getState().open).toBe(0);
});

it("gives the keyboard back to the terminal after the last dialog", () => {
  const { rerender } = render(<Shell dialogs={0} />);
  act(() => vi.runAllTimers());
  rerender(<Shell dialogs={2} />);
  rerender(<Shell dialogs={1} />);
  act(() => vi.runAllTimers());
  expect(focus).not.toHaveBeenCalled();
  rerender(<Shell dialogs={0} />);
  act(() => vi.runAllTimers());
  expect(focus).toHaveBeenCalledOnce();
});

it("takes it from nothing that has it, nor from the next dialog", () => {
  const { container, rerender } = render(<Shell dialogs={1} />);
  rerender(<Shell dialogs={0} />);
  rerender(<Shell dialogs={1} />);
  act(() => vi.runAllTimers());
  rerender(<Shell dialogs={0} />);
  container.querySelector("input")!.focus();
  act(() => vi.runAllTimers());
  expect(focus).not.toHaveBeenCalled();
});

describe("with an editor", () => {
  let endCode = () => {};

  /** A dialog whose field takes the keyboard at once, as in the palette. */
  function Editor({ dialogs }: { dialogs: number }) {
    useKeyboardHome();
    return (
      <>
        <section data-editor aria-label="area" tabIndex={-1}>
          <button type="button">a.ts</button>
          <div data-editor-tree>
            <div role="tree" tabIndex={-1} />
          </div>
          <div data-editor-code>
            <textarea aria-label="code" />
          </div>
        </section>
        <button type="button">elsewhere</button>
        {Array.from({ length: dialogs }, (_, index) => (
          <div key={index}>
            <OverlayMark />
            <input autoFocus aria-label={`dialog ${index}`} />
          </div>
        ))}
      </>
    );
  }

  const code = () => screen.getByRole("textbox", { name: "code" });
  const editor = (state: { isOpen?: boolean; covers?: boolean }) =>
    act(() => useEditorStore.setState(state));

  /** With one file that is chosen. */
  function show() {
    useProjectStore.setState({ activeProjectId: "p" });
    useEditorStore.setState({
      isOpen: true,
      covers: false,
      selected: { p: "tab" },
    });
    const { rerender } = render(<Editor dialogs={0} />);
    endCode = noteShownFile({ tabId: "tab", focus: () => code().focus() });
    act(() => vi.runAllTimers());
    return (dialogs: number) => rerender(<Editor dialogs={dialogs} />);
  }
  const settle = () => act(() => vi.runAllTimers());

  afterEach(() => {
    endCode();
    resetEditorForTests();
    useProjectStore.setState({ activeProjectId: null });
    useUiStore.setState({ previewed: null });
  });

  it("gives the keyboard back to the code if it was there", () => {
    const open = show();
    code().focus();
    expect(hadKeyboard()).toBe(false);
    open(1);
    expect(screen.getByRole("textbox", { name: "dialog 0" })).toHaveFocus();
    expect(hadKeyboard()).toBe(true);
    open(0);
    settle();
    expect(code()).toHaveFocus();
    expect(focus).not.toHaveBeenCalled();
    expect(hadKeyboard()).toBe(false);
  });

  it("remembers it over several dialogs, one after the other", () => {
    const open = show();
    code().focus();
    open(1);
    open(0);
    open(2);
    settle();
    open(1);
    settle();
    open(0);
    settle();
    expect(code()).toHaveFocus();
  });

  const elsewhere = () => screen.getByRole("button", { name: "elsewhere" });
  const tab = () => screen.getByRole("button", { name: "a.ts" });

  it("gives it to the terminal if it was somewhere else, also next time", () => {
    const open = show();
    for (const place of [code(), elsewhere(), tab()]) {
      place.focus();
      focus.mockClear();
      open(1);
      expect(hadKeyboard()).toBe(place !== elsewhere());
      open(0);
      settle();
      expect(focus).toHaveBeenCalledTimes(place === elsewhere() ? 1 : 0);
      if (place !== elsewhere()) expect(code()).toHaveFocus();
    }
  });

  it("gives it to the area when what had it there is gone", () => {
    const open = show();
    tab().focus();
    open(1);
    tab().remove();
    open(0);
    settle();
    expect(code()).toHaveFocus();
    expect(focus).not.toHaveBeenCalled();
  });

  // In WebKit, a click on a button takes the keyboard and gives it to nobody.
  it("gives it back to the code that lost it to nobody", () => {
    const open = show();
    code().focus();
    code().blur();
    expect(document.body).toHaveFocus();
    open(1);
    expect(hadKeyboard()).toBe(true);
    open(0);
    settle();
    expect(code()).toHaveFocus();
    expect(focus).not.toHaveBeenCalled();
  });

  it("takes it from no terminal that had it later, and lost it as well", () => {
    const open = show();
    code().focus();
    // As xterm does: something of the terminal gets it.
    elsewhere().focus();
    elsewhere().blur();
    open(1);
    expect(hadKeyboard()).toBe(false);
    open(0);
    settle();
    expect(focus).toHaveBeenCalledOnce();
  });

  it("gives it to the terminal when the area was closed meanwhile", () => {
    const open = show();
    editor({ covers: true });
    code().focus();
    open(1);
    editor({ isOpen: false, covers: false });
    open(0);
    settle();
    expect(focus).toHaveBeenCalledOnce();
    expect(code()).not.toHaveFocus();
  });

  it("gives it back to the code when the window has become larger", () => {
    const open = show();
    editor({ covers: true });
    code().focus();
    open(1);
    editor({ covers: false });
    open(0);
    settle();
    expect(code()).toHaveFocus();
    expect(focus).not.toHaveBeenCalled();
  });

  it("gives it to a terminal that was just chosen", () => {
    const open = show();
    code().focus();
    open(1);
    act(() => useUiStore.setState({ previewed: "t" }));
    open(0);
    settle();
    expect(focus).toHaveBeenCalledOnce();
  });

  it("gives it to the code if the user was there while a terminal opens", () => {
    const open = show();
    act(() => useUiStore.setState({ previewed: "t" }));
    code().focus();
    open(1);
    open(0);
    settle();
    expect(code()).toHaveFocus();
    expect(focus).not.toHaveBeenCalled();
    // Not when that is looked at in its place.
    editor({ covers: true });
    code().focus();
    open(1);
    open(0);
    code().blur();
    settle();
    expect(focus).toHaveBeenCalledOnce();
  });

  it("gives it to the code of an area that was opened from there", () => {
    const open = show();
    editor({ isOpen: false });
    open(1);
    editor({ isOpen: true });
    open(0);
    settle();
    expect(code()).toHaveFocus();
  });

  it("gives it to the code when no terminal is in sight", () => {
    const open = show();
    editor({ covers: true });
    open(1);
    open(0);
    settle();
    expect(code()).toHaveFocus();
  });

  const noFile = () =>
    act(() => useEditorStore.setState({ selected: { p: null } }));
  const region = () => screen.getByRole("region", { name: "area" });

  it("gives it to the area when its last file was closed from there", () => {
    const open = show();
    code().focus();
    open(1);
    noFile();
    open(0);
    settle();
    expect(region()).toHaveFocus();
    // And again, as no file is there.
    open(1);
    open(0);
    settle();
    expect(region()).toHaveFocus();
    expect(focus).not.toHaveBeenCalled();
  });

  it("gives it to an area without a file when it was just opened, or covers the terminals", () => {
    const open = show();
    noFile();
    editor({ isOpen: false });
    open(1);
    editor({ isOpen: true });
    open(0);
    settle();
    expect(region()).toHaveFocus();
    expect(focus).not.toHaveBeenCalled();

    elsewhere().focus();
    open(1);
    open(0);
    settle();
    expect(focus).toHaveBeenCalledOnce();
    editor({ covers: true });
    open(1);
    open(0);
    settle();
    expect(focus).toHaveBeenCalledOnce();
    expect(region()).toHaveFocus();
  });

  it("gives it back to the tree when it was there, and only then", () => {
    const open = show();
    const tree = screen.getByRole("tree");
    const end = noteShownTree({ focus: () => tree.focus() });
    for (const place of [tree, code()]) {
      place.focus();
      open(1);
      open(0);
      settle();
      expect(place).toHaveFocus();
    }
    // It has folded away meanwhile.
    tree.focus();
    open(1);
    end();
    tree.remove();
    open(0);
    settle();
    expect(code()).toHaveFocus();
  });
});

it("leaves the terminal alone while Jira is over it", () => {
  useUiStore.setState({ jira: {} });
  const { rerender } = render(<Shell dialogs={1} />);
  rerender(<Shell dialogs={0} />);
  act(() => vi.runAllTimers());
  expect(focus).not.toHaveBeenCalled();
  useUiStore.setState({ jira: null });
});
