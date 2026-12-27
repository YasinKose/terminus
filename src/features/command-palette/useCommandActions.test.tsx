import { act, render, renderHook, screen } from "@testing-library/react";
import { toast } from "sonner";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OverlayMark, useOverlays } from "@/components/ui/overlay-mark";
import {
  resetEditorForTests,
  useEditorStore,
} from "@/features/editor/editorStore";
import { tabElementId } from "@/features/editor/focusCode";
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
import { resetTerminalStoreForTests } from "@/features/terminal/terminalStore";
import { useUiStore } from "@/features/ui/uiStore";
import { useWorkspaceStore } from "@/features/workspaces/workspaceStore";
import type { EditorApi } from "@/lib/tauri/editor";
import {
  resetCloseRequestStoreForTests,
  useCloseRequestStore,
} from "@/stores/closeRequestStore";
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
  useUiStore.setState({ terminalSearch: null, previewed: null });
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
      <section data-editor>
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
    render(<Area />);
  }
  const code = () => screen.getByRole("textbox", { name: "code" });
  const goToCode = () => code().focus();

  beforeEach(() => {
    useProjectStore.setState({ activeProjectId: "p1" });
    getDefaultTerminalRuntimeRegistry(() => ({
      open: vi.fn(),
      write: vi.fn(),
      focus,
      fit: vi.fn(),
      dispose: vi.fn(),
    }))
      .acquire("t1")
      .attach(document.createElement("div"));
    focus.mockClear();
  });
  afterEach(() => {
    resetDefaultTerminalRuntimeRegistryForTests();
    useProjectStore.setState({ activeProjectId: null });
    useOverlays.setState({ from: null });
  });

  it("closes the tab, never the terminal, while the code has the keyboard", async () => {
    await open("a.ts", "b.ts");
    const { closePane } = commands();
    goToCode();
    act(closePane);
    expect(paths()).toEqual(["a.ts"]);
    // Until its code is there, it is not in the terminal.
    expect(screen.getByRole("button", { name: "a.ts" })).toHaveFocus();
    expect(focus).not.toHaveBeenCalled();
    act(closePane);
    expect(paths()).toEqual([]);
    expect(focus).toHaveBeenCalledOnce();
    expect(store().isOpen).toBe(true);
    expect(request()).toBeNull();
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
    vi.spyOn(toast, "error").mockReturnValue("");
    await open("a.ts");
    act(() => store().noteEdit(store().tabs[0]!.id, true));
    goToCode();
    act(commands().closePane);
    expect(paths()).toEqual(["a.ts"]);
    expect(code()).toHaveFocus();
    expect(toast.error).toHaveBeenCalledOnce();
    expect(request()).toBeNull();
  });

  it("closes the tab of an editor over the terminals, then that, then the terminal", async () => {
    await open("a.ts");
    act(() => useEditorStore.setState({ covers: true }));
    const { closePane } = commands();
    act(closePane);
    expect(paths()).toEqual([]);
    expect(store().isOpen).toBe(true);
    focus.mockClear();
    act(closePane);
    expect(store().isOpen).toBe(false);
    expect(focus).toHaveBeenCalledOnce();
    expect(request()).toBeNull();
    act(closePane);
    expect(request()).toMatchObject({ kind: "terminal", sessionId: "t1" });
  });

  it("means the terminal while one is looked at", async () => {
    await open("a.ts");
    useUiStore.setState({ previewed: "t1" });
    goToCode();
    act(commands().closePane);
    expect(request()).toMatchObject({ kind: "terminal", sessionId: "t1" });
    expect(paths()).toEqual(["a.ts"]);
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

it("finds nothing in one that is stopped", () => {
  commands().findInTerminal();
  expect(useUiStore.getState().terminalSearch?.sessionId).toBe("t1");
  useUiStore.setState({ terminalSearch: null });
  useSessionMemory.setState({ entries: { t1: { stopped: true } } });
  commands().findInTerminal();
  expect(useUiStore.getState().terminalSearch).toBeNull();
});
