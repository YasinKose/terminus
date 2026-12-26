import { renderHook } from "@testing-library/react";
import { toast } from "sonner";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createTerminalLeaf, type TerminalLeaf } from "@/features/panes/model";
import {
  resetSessionMemoryForTests,
  useSessionMemory,
} from "@/features/sessions/sessionMemory";
import { useSourcePreviewStore } from "@/features/source-preview/sourcePreviewStore";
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
  useUiStore.setState({ terminalSearch: null });
});
afterEach(() => {
  useWorkspaceStore.setState({ workspaces: [], activeWorkspaceId: null });
});

const request = () => useCloseRequestStore.getState().request;

it.each(["newTerminal", "splitHorizontal", "splitVertical"] as const)(
  "shows the terminals instead of a file for %s",
  async (command) => {
    useSourcePreviewStore.setState({ active: true, projectId: "p1" });
    const actions = commands();
    const saveWorkspace = vi
      .spyOn(useWorkspaceStore.getState(), "saveWorkspace")
      .mockImplementation(async (record) => ({ ...record, initialized: true }));
    await actions[command]();
    expect(saveWorkspace).toHaveBeenCalledOnce();
    expect(useSourcePreviewStore.getState().active).toBe(false);
    saveWorkspace.mockRestore();
  },
);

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
