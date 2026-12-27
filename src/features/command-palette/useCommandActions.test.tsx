import { renderHook } from "@testing-library/react";
import { toast } from "sonner";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  resetEditorForTests,
  useEditorStore,
} from "@/features/editor/editorStore";
import { createTerminalLeaf, type TerminalLeaf } from "@/features/panes/model";
import {
  resetSessionMemoryForTests,
  useSessionMemory,
} from "@/features/sessions/sessionMemory";
import { resetTerminalStoreForTests } from "@/features/terminal/terminalStore";
import { useUiStore } from "@/features/ui/uiStore";
import { useWorkspaceStore } from "@/features/workspaces/workspaceStore";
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

it("hides the editor and does not close the terminal behind it", () => {
  useEditorStore.setState({ isOpen: true, covers: true });
  const { closePane } = commands();
  closePane();
  expect(useEditorStore.getState().isOpen).toBe(false);
  expect(request()).toBeNull();
  closePane();
  expect(request()).toMatchObject({ kind: "terminal", sessionId: "t1" });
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
