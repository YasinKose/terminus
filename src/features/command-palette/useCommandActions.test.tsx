import { act, render, renderHook, screen } from "@testing-library/react";
import { toast } from "sonner";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OverlayMark, useOverlays } from "@/components/ui/overlay-mark";
import {
  resetEditorForTests,
  useEditorStore,
} from "@/features/editor/editorStore";
import {
  focusEditor,
  hadKeyboard,
  noteShownArea,
  noteShownFile,
  tabElementId,
} from "@/features/editor/focusCode";
import { useAttentionStore } from "@/features/notifications/attention";
import { createTerminalLeaf, type TerminalLeaf } from "@/features/panes/model";
import { useProjectStore } from "@/features/projects/projectStore";
import {
  resetSessionMemoryForTests,
  useSessionMemory,
} from "@/features/sessions/sessionMemory";
import {
  getDefaultTerminalRuntimeRegistry,
  resetDefaultTerminalRuntimeRegistryForTests,
} from "@/features/terminal/runtime";
import {
  resetTerminalStoreForTests,
  useTerminalStore,
} from "@/features/terminal/terminalStore";
import { terminalCover, useUiStore } from "@/features/ui/uiStore";
import { useWorkspaceStore } from "@/features/workspaces/workspaceStore";
import type { WorkspaceRecord } from "@/lib/tauri/contracts";
import type { EditorApi } from "@/lib/tauri/editor";
import {
  resetCloseRequestStoreForTests,
  useCloseRequestStore,
} from "@/stores/closeRequestStore";
import { stubTerminal } from "@/test/terminalRuntime";
import { useCommandActions } from "./useCommandActions";

const info = vi.spyOn(toast, "info");

function commands(leaf: Partial<TerminalLeaf> = {}) {
  useWorkspaceStore.setState({
    activeWorkspaceId: "w1",
    workspaces: [
      {
        id: "w1",
        projectId: "p1",
        name: "Main",
        rootJson: JSON.stringify(createTerminalLeaf("t1", leaf)),
        activePaneId: "t1",
        position: 0,
        createdAt: 0,
        updatedAt: 0,
        initialized: true,
      },
    ],
  });
  const { result } = renderHook(() =>
    useCommandActions({
      setPaletteOpen: () => undefined,
      openTerminalsSearch: () => undefined,
    }),
  );
  return result.current;
}

beforeEach(() => {
  info.mockClear();
  resetTerminalStoreForTests();
  resetSessionMemoryForTests();
  resetCloseRequestStoreForTests();
  resetEditorForTests();
  useUiStore.setState({
    terminalSearch: null,
    previewed: null,
    jira: null,
    focusedPanes: {},
  });
});
afterEach(() => {
  useWorkspaceStore.setState({ workspaces: [], activeWorkspaceId: null });
});

const request = () => useCloseRequestStore.getState().request;

it.each(["newTerminal", "splitHorizontal", "splitVertical"] as const)(
  "shows the terminals instead of an editor over them for %s",
  async (command) => {
    useEditorStore.setState({ isOpen: true, covers: true });
    const actions = commands();
    let isCovered = true;
    const saveWorkspace = vi
      .spyOn(useWorkspaceStore.getState(), "saveWorkspace")
      .mockImplementation(async (record) => {
        isCovered = useEditorStore.getState().isOpen;
        return { ...record, initialized: true };
      });
    await actions[command]();
    // Before the new terminal is there, not after it.
    expect(saveWorkspace).toHaveBeenCalledOnce();
    expect(isCovered).toBe(false);
    saveWorkspace.mockRestore();
  },
);

it.each(["newTerminal", "splitHorizontal", "splitVertical"] as const)(
  "leaves an editor beside the terminals open for %s",
  async (command) => {
    useEditorStore.setState({ isOpen: true, covers: false });
    const actions = commands();
    const saveWorkspace = vi
      .spyOn(useWorkspaceStore.getState(), "saveWorkspace")
      .mockImplementation(async (record) => ({ ...record, initialized: true }));
    await actions[command]();
    expect(saveWorkspace).toHaveBeenCalledOnce();
    expect(useEditorStore.getState().isOpen).toBe(true);
    saveWorkspace.mockRestore();
  },
);

it("leaves an editor alone that covers another workspace by then", async () => {
  const actions = commands();
  const saveWorkspace = vi
    .spyOn(useWorkspaceStore.getState(), "saveWorkspace")
    .mockImplementation(async (record) => ({ ...record, initialized: true }));
  const adding = actions.newTerminal();
  // The user goes on while the folder is looked up.
  useWorkspaceStore.setState({ activeWorkspaceId: "w2" });
  useEditorStore.setState({ isOpen: true, covers: true });
  await adding;
  expect(saveWorkspace).toHaveBeenCalledOnce();
  expect(useEditorStore.getState().isOpen).toBe(true);
  saveWorkspace.mockRestore();
});

describe("with the editor", () => {
  const focus = vi.fn();
  const store = () => useEditorStore.getState();
  const paths = () => store().tabs.map(({ path }) => path);

  /** Only what the action asks for: who has the keyboard, and the tabs. */
  function Area() {
    const { isOpen, tabs, selected } = useEditorStore();
    if (!isOpen) return null;
    return (
      <section data-editor aria-label="Editor" tabIndex={-1}>
        {tabs.map(({ id, path }) => (
          <button type="button" key={id} id={tabElementId(id)}>
            {path}
          </button>
        ))}
        {selected.p1 ? (
          <div data-editor-code>
            <textarea aria-label="code" />
          </div>
        ) : null}
      </section>
    );
  }

  async function open(...files: string[]) {
    store().setApi({
      read: async (_, path) => ({
        path,
        text: "text",
        version: "v1",
        stamp: "s1",
        lineEnding: "lf",
        hasBom: false,
        byteSize: 4,
        readOnly: null,
      }),
    } as Partial<EditorApi> as EditorApi);
    for (const path of files) {
      await store().openFile({ projectId: "p1", root: "/p1" }, path);
    }
    store().setOpen(true);
    render(
      <>
        <Area />
        <button type="button">terminal</button>
      </>,
    );
  }
  /** As a click in WebKit does it: nobody has the keyboard. */
  const loseKeyboard = () => {
    const { activeElement } = document;
    if (activeElement instanceof HTMLElement) activeElement.blur();
    expect(document.body).toHaveFocus();
  };
  const code = () => screen.getByRole("textbox", { name: "code" });
  const goToCode = () => code().focus();
  const region = () => screen.getByRole("region", { name: "Editor" });

  beforeEach(() => {
    useProjectStore.setState({ activeProjectId: "p1" });
    stubTerminal("t1", focus);
    focus.mockClear();
  });
  afterEach(() => {
    resetDefaultTerminalRuntimeRegistryForTests();
    useProjectStore.setState({ activeProjectId: null });
    useOverlays.setState({ from: null });
  });

  it.each([
    ["beside the terminals", false],
    ["over the terminals", true],
  ])("closes tab by tab, then the area %s, then the terminal", async (_, covers) => {
    await open("a.ts", "b.ts");
    act(() => useEditorStore.setState({ covers }));
    const { closePane } = commands();
    goToCode();
    act(closePane);
    expect(paths()).toEqual(["a.ts"]);
    // Until its code is there, it is not in the terminal.
    expect(region()).toHaveFocus();
    expect(focus).not.toHaveBeenCalled();
    act(closePane);
    expect(paths()).toEqual([]);
    expect(store().isOpen).toBe(true);
    // The next press is not for a terminal yet.
    expect(region()).toHaveFocus();
    expect(focus).not.toHaveBeenCalled();
    act(closePane);
    expect(store().isOpen).toBe(false);
    expect(focus).toHaveBeenCalledOnce();
    expect(request()).toBeNull();
    act(closePane);
    expect(request()).toMatchObject({ kind: "terminal", sessionId: "t1" });
  });

  it("closes the tab from the tabs, too, and from a palette over them", async () => {
    await open("a.ts", "b.ts");
    const { closePane } = commands();
    act(() => screen.getByRole("button", { name: "b.ts" }).focus());
    const palette = render(<OverlayMark />);
    screen.getByRole("button", { name: "b.ts" }).blur();
    act(closePane);
    expect(paths()).toEqual(["a.ts"]);
    expect(request()).toBeNull();
    palette.unmount();
  });

  it("keeps a tab with unsaved text, and the keyboard in it", async () => {
    await open("a.ts");
    act(() => store().noteEdit(store().tabs[0]!.id, true));
    goToCode();
    act(commands().closePane);
    expect(paths()).toEqual(["a.ts"]);
    expect(code()).toHaveFocus();
    expect(store().closingTab).toBe(store().tabs[0]!.id);
    expect(request()).toBeNull();
  });

  it("goes by who had the keyboard last when nobody has it", async () => {
    await open("a.ts", "b.ts");
    const { closePane } = commands();
    goToCode();
    loseKeyboard();
    act(closePane);
    expect(paths()).toEqual(["a.ts"]);
    expect(region()).toHaveFocus();
    expect(request()).toBeNull();

    // A terminal had it later.
    goToCode();
    screen.getByRole("button", { name: "terminal" }).focus();
    loseKeyboard();
    act(closePane);
    expect(paths()).toEqual(["a.ts"]);
    expect(request()).toMatchObject({ kind: "terminal", sessionId: "t1" });
  });

  describe("that is not drawn yet, while its first file is read", () => {
    const terminal = () => screen.getByRole("button", { name: "terminal" });

    beforeEach(() => {
      store().setApi({
        read: () => new Promise(() => {}),
      } as Partial<EditorApi> as EditorApi);
      render(<button type="button">terminal</button>);
      terminal().focus();
    });

    /** As from the Git panel. */
    const openFile = () => {
      void store().openFile({ projectId: "p1", root: "/p1" }, "a.ts");
      focusEditor();
    };

    it.each([
      ["where it was", () => undefined],
      ["at nobody", loseKeyboard],
    ])(
      "closes the file, the area, then the terminal, with the keyboard %s",
      (_, click) => {
        const { closePane } = commands();
        click();
        openFile();
        closePane();
        expect(paths()).toEqual([]);
        expect(store().isOpen).toBe(true);
        closePane();
        expect(store().isOpen).toBe(false);
        expect(focus).toHaveBeenCalledOnce();
        expect(request()).toBeNull();
        closePane();
        expect(request()).toMatchObject({ kind: "terminal", sessionId: "t1" });
      },
    );

    describe("from the palette", () => {
      /** With the field that has the keyboard. */
      const openPalette = () => {
        render(
          <>
            <OverlayMark />
            <input aria-label="palette" />
          </>,
        );
        screen.getByRole("textbox", { name: "palette" }).focus();
      };

      it.each([
        ["where it was", () => undefined],
        ["at nobody", loseKeyboard],
      ])("closes the file, with the keyboard %s", (_, click) => {
        const { closePane } = commands();
        click();
        openFile();
        openPalette();
        closePane();
        expect(paths()).toEqual([]);
        expect(request()).toBeNull();
      });

      it.each([
        ["alone", false],
        ["with its file", true],
      ])("closes the file when the area is drawn behind it %s", async (_, hasFile) => {
        const { closePane } = commands();
        openFile();
        openPalette();
        render(<section data-editor aria-label="Editor" tabIndex={-1} />);
        const show = vi.fn();
        const file = { tabId: store().tabs[0]!.id, focus: show };
        // What is inside the area is there first.
        const end = hasFile ? noteShownFile(file) : () => undefined;
        noteShownArea();
        await act(async () => undefined);
        // Who writes in the palette is not interrupted.
        expect(screen.getByRole("textbox", { name: "palette" })).toHaveFocus();
        expect(show).not.toHaveBeenCalled();
        // Goes there when the palette closes.
        expect(hadKeyboard()).toBe(true);
        closePane();
        expect(paths()).toEqual([]);
        expect(request()).toBeNull();
        end();
      });

      it("means the terminal that got the keyboard before it", () => {
        const { closePane } = commands();
        openFile();
        render(<button type="button">another terminal</button>);
        screen.getByRole("button", { name: "another terminal" }).focus();
        openPalette();
        closePane();
        expect(request()).toMatchObject({ kind: "terminal", sessionId: "t1" });
        expect(paths()).toEqual(["a.ts"]);
      });
    });

    it("means the terminal that got the keyboard meanwhile", async () => {
      const { closePane, focusNeighborPane } = commands();
      loseKeyboard();
      openFile();
      terminal().focus();
      closePane();
      expect(request()).toMatchObject({ kind: "terminal", sessionId: "t1" });
      expect(paths()).toEqual(["a.ts"]);

      // With the key that goes there, from where it was before.
      useCloseRequestStore.getState().clear();
      focusEditor();
      await focusNeighborPane("left");
      expect(focus).toHaveBeenCalledOnce();
      closePane();
      expect(request()).toMatchObject({ kind: "terminal", sessionId: "t1" });
    });
  });

  it("means the terminal that is looked at in place of the code", async () => {
    await open("a.ts");
    act(() => useEditorStore.setState({ covers: true }));
    useUiStore.setState({ previewed: "t1" });
    goToCode();
    act(commands().closePane);
    expect(request()).toMatchObject({ kind: "terminal", sessionId: "t1" });
    expect(paths()).toEqual(["a.ts"]);
  });

  it("means the terminal that was just picked until the user is in the code", async () => {
    await open("a.ts");
    const { closePane } = commands();
    goToCode();
    loseKeyboard();
    // It is still being opened, beside the code.
    useUiStore.setState({ previewed: "t1" });
    act(closePane);
    expect(request()).toMatchObject({ kind: "terminal", sessionId: "t1" });
    expect(paths()).toEqual(["a.ts"]);

    act(() => useCloseRequestStore.getState().clear());
    goToCode();
    act(closePane);
    expect(request()).toBeNull();
    expect(paths()).toEqual([]);
  });

  it("opens and closes the area with its tabs, and gives the terminal the keyboard", async () => {
    await open("a.ts");
    goToCode();
    const { toggleEditor } = commands();
    act(toggleEditor);
    expect(store().isOpen).toBe(false);
    expect(screen.queryByRole("textbox", { name: "code" })).toBeNull();
    expect(focus).toHaveBeenCalledOnce();
    expect(paths()).toEqual(["a.ts"]);
    act(toggleEditor);
    expect(store().isOpen).toBe(true);
    expect(focus).toHaveBeenCalledOnce();
  });

  describe("and the keys that go from one to the next", () => {
    const sides = ["left", "right", "top", "bottom"] as const;
    afterEach(() => useAttentionStore.setState({ waiting: {}, since: {} }));
    const terminal = () => screen.getByRole("button", { name: "terminal" });

    it("gives the keyboard to the terminal on its left, and nothing else", async () => {
      await open("a.ts");
      const { focusNeighborPane } = commands();
      goToCode();
      for (const side of sides.slice(1)) await focusNeighborPane(side);
      expect(code()).toHaveFocus();
      expect(focus).not.toHaveBeenCalled();
      await focusNeighborPane("left");
      expect(focus).toHaveBeenCalledOnce();
      expect(store().isOpen).toBe(true);

      act(() => screen.getByRole("button", { name: "a.ts" }).focus());
      await focusNeighborPane("left");
      expect(focus).toHaveBeenCalledTimes(2);

      goToCode();
      loseKeyboard();
      await focusNeighborPane("left");
      expect(focus).toHaveBeenCalledTimes(3);
    });

    it("gives it to the editor on the right of the last terminal", async () => {
      await open("a.ts");
      const { focusNeighborPane } = commands();
      terminal().focus();
      for (const side of ["left", "top", "bottom"] as const) {
        await focusNeighborPane(side);
      }
      expect(terminal()).toHaveFocus();
      await focusNeighborPane("right");
      expect(region()).toHaveFocus();
      expect(focus).not.toHaveBeenCalled();
    });

    /** With a second terminal on the right. Gives what saves a choice. */
    function splitTerminal() {
      useWorkspaceStore.setState(({ workspaces }) => ({
        workspaces: workspaces.map((workspace) => ({
          ...workspace,
          rootJson: JSON.stringify({
            type: "split",
            id: "s",
            direction: "row",
            sizes: [50, 50],
            children: [createTerminalLeaf("t1"), createTerminalLeaf("t2")],
          }),
        })),
      }));
      return vi
        .spyOn(useWorkspaceStore.getState(), "saveWorkspace")
        .mockImplementation(async (record) => {
          const saved = { ...record, initialized: true };
          useWorkspaceStore.setState({ workspaces: [saved] });
          return saved;
        });
    }

    it("goes to the next terminal first", async () => {
      await open("a.ts");
      const { focusNeighborPane } = commands();
      const saveWorkspace = splitTerminal();
      terminal().focus();
      await focusNeighborPane("right");
      expect(saveWorkspace).toHaveBeenCalledOnce();
      expect(terminal()).toHaveFocus();
      await focusNeighborPane("right");
      expect(region()).toHaveFocus();
      expect(saveWorkspace).toHaveBeenCalledOnce();
      saveWorkspace.mockRestore();
    });

    it("chooses no terminal behind the area that covers them", async () => {
      await open("a.ts");
      act(() => useEditorStore.setState({ covers: true }));
      const { focusNeighborPane } = commands();
      const saveWorkspace = splitTerminal();
      terminal().focus();
      for (const side of sides) await focusNeighborPane(side);
      expect(saveWorkspace).not.toHaveBeenCalled();
      expect(focus).not.toHaveBeenCalled();
      // One that is looked at is in front of it.
      useUiStore.setState({ previewed: "t1" });
      await focusNeighborPane("right");
      expect(saveWorkspace).toHaveBeenCalledOnce();
      saveWorkspace.mockRestore();
    });

    it.each([
      ["the area covers the terminals", { covers: true }, null],
      ["a terminal is looked at in its place", { covers: true }, "t1"],
      ["the area is closed", { isOpen: false }, null],
    ])("leaves the keyboard where it is while %s", async (_, state, previewed) => {
      await open("a.ts");
      const { focusNeighborPane } = commands();
      act(() => useEditorStore.setState(state));
      useUiStore.setState({ previewed });
      terminal().focus();
      await focusNeighborPane("right");
      expect(terminal()).toHaveFocus();
      if (store().isOpen) {
        goToCode();
        for (const side of sides) await focusNeighborPane(side);
        expect(code()).toHaveFocus();
      }
      expect(focus).not.toHaveBeenCalled();
    });

    it("goes from the code to a terminal that is still being opened", async () => {
      await open("a.ts");
      const { focusNeighborPane, nextWaiting } = commands();
      useUiStore.setState({ previewed: "t1" });
      goToCode();
      for (const side of sides.slice(1)) await focusNeighborPane(side);
      expect(code()).toHaveFocus();
      expect(focus).not.toHaveBeenCalled();
      await focusNeighborPane("left");
      expect(focus).toHaveBeenCalledOnce();

      useAttentionStore.setState({ waiting: { t1: "blocked" }, since: { t1: 1 } });
      goToCode();
      await nextWaiting();
      expect(focus).toHaveBeenCalledTimes(2);
    });

    it("goes to the terminal beside it when only that one waits", async () => {
      await open("a.ts");
      const { nextWaiting } = commands();
      useAttentionStore.setState({ waiting: { t1: "blocked" }, since: { t1: 1 } });
      goToCode();
      await nextWaiting();
      expect(focus).toHaveBeenCalledOnce();
      goToCode();
      loseKeyboard();
      await nextWaiting();
      expect(focus).toHaveBeenCalledTimes(2);
      expect(info).not.toHaveBeenCalled();
      // There already.
      terminal().focus();
      await nextWaiting();
      expect(focus).toHaveBeenCalledTimes(2);
      expect(info).toHaveBeenCalledExactlyOnceWith(
        "Only this terminal is waiting for you.",
      );
    });

    it("stays in the code while another terminal is looked at", async () => {
      await open("a.ts");
      const { nextWaiting } = commands();
      useAttentionStore.setState({ waiting: { t1: "blocked" }, since: { t1: 1 } });
      useUiStore.setState({ previewed: "t2" });
      goToCode();
      await nextWaiting();
      expect(focus).not.toHaveBeenCalled();
      expect(info).toHaveBeenCalledOnce();
    });

    it("says that none waits, and stays in the code", async () => {
      await open("a.ts");
      goToCode();
      await commands().nextWaiting();
      expect(code()).toHaveFocus();
      expect(focus).not.toHaveBeenCalled();
      expect(info).toHaveBeenCalledOnce();
    });

    it("changes who gets the keyboard after the palette, too", async () => {
      await open("a.ts");
      const { focusNeighborPane } = commands();
      goToCode();
      const palette = render(<OverlayMark />);
      expect(hadKeyboard()).toBe(true);
      await focusNeighborPane("left");
      expect(hadKeyboard()).toBe(false);
      terminal().focus();
      await focusNeighborPane("right");
      expect(hadKeyboard()).toBe(true);
      palette.unmount();
    });
  });
});

it.each([
  ["beside the editor", { covers: false, previewed: null }],
  ["that is looked at in place of the editor", { covers: true, previewed: "t1" }],
])("closes the terminal %s", (_, { covers, previewed }) => {
  useEditorStore.setState({ isOpen: true, covers });
  useUiStore.setState({ previewed });
  commands().closePane();
  expect(request()).toMatchObject({ kind: "terminal", sessionId: "t1" });
  expect(useEditorStore.getState().isOpen).toBe(true);
});

it("asks before it stops a terminal", () => {
  commands().stopTerminal();
  expect(request()).toMatchObject({ sessionId: "t1", stops: true });
});

it("does not ask to close one that cannot be stopped", () => {
  commands({ tmuxSession: "work" }).stopTerminal();
  useSessionMemory.setState({ entries: { t1: { stopped: true } } });
  commands().stopTerminal();
  expect(request()).toBeNull();
  expect(info).toHaveBeenCalledTimes(2);
});

it("asks before it stops all terminals of the workspace", () => {
  commands().stopWorkspace();
  expect(request()).toMatchObject({
    kind: "workspace",
    workspaceId: "w1",
    terminalIds: ["t1"],
    stops: true,
  });
});

it("asks nothing about a workspace that is being closed", () => {
  const { stopWorkspace } = commands();
  useUiStore.setState({ closingWorkspaces: ["w1"] });
  stopWorkspace();
  useUiStore.setState({ closingWorkspaces: [] });
  expect(request()).toBeNull();
  expect(info).not.toHaveBeenCalled();
});

it("says so when nothing in the workspace can be stopped", () => {
  commands({ tmuxSession: "work" }).stopWorkspace();
  useSessionMemory.setState({ entries: { t1: { stopped: true } } });
  commands().stopWorkspace();
  // It is on its way out, and the question could only close the workspace.
  useSessionMemory.setState({ entries: {} });
  useTerminalStore.getState().ensureSession("t1", "p1");
  useTerminalStore.getState().markClosing("t1");
  commands().stopWorkspace();
  expect(request()).toBeNull();
  expect(info).toHaveBeenCalledTimes(3);
});

it("finds nothing in one that is stopped", () => {
  commands().findInTerminal();
  expect(useUiStore.getState().terminalSearch?.sessionId).toBe("t1");
  useUiStore.setState({ terminalSearch: null });
  useSessionMemory.setState({ entries: { t1: { stopped: true } } });
  commands().findInTerminal();
  expect(useUiStore.getState().terminalSearch).toBeNull();
});

describe("hidden panes cannot receive commands", () => {
  const focus = vi.fn();
  const goToCommand = vi.fn(() => true);
  const ui = () => useUiStore.getState();
  let saved: WorkspaceRecord[] = [];

  /** Two panes beside each other, and Jira over them. */
  function behindJira() {
    const actions = commands();
    useWorkspaceStore.setState(({ workspaces }) => ({
      workspaces: workspaces.map((workspace) => ({
        ...workspace,
        rootJson: JSON.stringify({
          type: "split",
          id: "s",
          axis: "row",
          sizes: [50, 50],
          children: [createTerminalLeaf("t1"), createTerminalLeaf("t2")],
        }),
      })),
    }));
    ui().openJira();
    expect(terminalCover()).toBe("jira");
    return actions;
  }

  beforeEach(() => {
    saved = [];
    focus.mockClear();
    goToCommand.mockClear();
    for (const id of ["t1", "t2"]) {
      stubTerminal(id, focus);
      const runtime = getDefaultTerminalRuntimeRegistry().get(id);
      if (runtime) runtime.goToCommand = goToCommand;
    }
    vi.spyOn(
      useWorkspaceStore.getState(),
      "saveWorkspace",
    ).mockImplementation(async (record) => {
      saved.push(record);
      return { ...record, initialized: true };
    });
  });
  afterEach(() => {
    vi.mocked(useWorkspaceStore.getState().saveWorkspace).mockRestore();
    resetDefaultTerminalRuntimeRegistryForTests();
  });

  it("closes Jira, and only then a terminal", () => {
    const { closePane } = behindJira();
    closePane();
    expect(ui().jira).toBeNull();
    expect(request()).toBeNull();
    closePane();
    expect(request()).toMatchObject({ kind: "terminal", sessionId: "t1" });
  });

  it("closes Jira before a tab of the editor behind it", () => {
    useEditorStore.setState({ isOpen: true, covers: true });
    const { closePane } = behindJira();
    closePane();
    expect(ui().jira).toBeNull();
    expect(terminalCover()).toBe("editor");
    expect(useEditorStore.getState().isOpen).toBe(true);
  });

  it("does nothing to them", async () => {
    const actions = behindJira();
    actions.stopTerminal();
    actions.stopWorkspace();
    actions.findInTerminal();
    actions.goToCommand("previous");
    actions.toggleFocus();
    await actions.hidePane();
    await actions.continueTerminal();
    for (const side of ["left", "right", "top", "bottom"] as const) {
      await actions.focusNeighborPane(side);
    }
    expect(request()).toBeNull();
    expect(ui().terminalSearch).toBeNull();
    expect(ui().focusedPanes).toEqual({});
    expect(goToCommand).not.toHaveBeenCalled();
    expect(focus).not.toHaveBeenCalled();
    expect(saved).toEqual([]);
    expect(terminalCover()).toBe("jira");
  });

  it("leaves one maximized that is", () => {
    const actions = behindJira();
    ui().setFocusedPane("w1", "t1");
    actions.toggleFocus();
    expect(ui().focusedPanes.w1).toBe("t1");
  });

  it("does not go into the editor behind it", async () => {
    useEditorStore.setState({ isOpen: true, covers: false });
    const { focusNeighborPane } = behindJira();
    for (const side of ["left", "right"] as const) await focusNeighborPane(side);
    expect(terminalCover()).toBe("jira");
    expect(useEditorStore.getState().isOpen).toBe(true);
    expect(focus).not.toHaveBeenCalled();
  });

  it("takes a terminal that is looked at in place of Jira", () => {
    const actions = behindJira();
    ui().setPreviewed("t1");
    actions.stopTerminal();
    expect(request()).toMatchObject({ sessionId: "t1", stops: true });
  });

  it.each(["newTerminal", "splitHorizontal", "splitVertical"] as const)(
    "comes away for %s before the new terminal is there",
    async (command) => {
      const actions = behindJira();
      let cover: unknown = "never saved";
      vi.mocked(
        useWorkspaceStore.getState().saveWorkspace,
      ).mockImplementation(async (record) => {
        cover = terminalCover();
        return { ...record, initialized: true };
      });
      await actions[command]();
      expect(cover).toBeNull();
      expect(ui().jira).toBeNull();
    },
  );

  it.each(["nextWorkspace", "prevWorkspace"] as const)(
    "shows the only workspace there is for %s",
    async (command) => {
      const select = vi
        .spyOn(useProjectStore.getState(), "selectWorkspace")
        .mockResolvedValue(undefined);
      useProjectStore.setState({ activeProjectId: "p1" });
      await behindJira()[command]();
      expect(select).toHaveBeenCalledExactlyOnceWith("p1", "w1");
      expect(ui().jira).toBeNull();
      expect(focus).toHaveBeenCalledOnce();
      useProjectStore.setState({ activeProjectId: null });
      select.mockRestore();
    },
  );
});
