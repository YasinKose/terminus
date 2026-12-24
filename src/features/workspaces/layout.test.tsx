import {
  act,
  fireEvent,
  render,
  renderHook,
  screen,
} from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/components/ui/tooltip";
import { useCommandActions } from "@/features/command-palette/useCommandActions";
import { createTerminalLeaf } from "@/features/panes/model";
import { SnippetsPanel } from "@/features/snippets/SnippetsPanel";
import { useSnippetStore } from "@/features/snippets/snippetStore";
import * as runtime from "@/features/terminal/runtime";
import { useTerminalStore } from "@/features/terminal/terminalStore";
import { useUiStore } from "@/features/ui/uiStore";
import type { WorkspaceRecord } from "@/lib/tauri/contracts";
import { useCloseRequestStore } from "@/stores/closeRequestStore";
import { activatePane, changeLayout, currentPane } from "./layout";
import { useWorkspaceStore } from "./workspaceStore";

const root = (...ids: string[]) =>
  JSON.stringify({
    type: "split",
    id: "s",
    direction: "row",
    children: ids.map((id) => createTerminalLeaf(id)),
    sizes: ids.map(() => 100 / ids.length),
  });
const record: WorkspaceRecord = {
  id: "w1",
  projectId: "p1",
  name: "First",
  rootJson: root("a", "b", "c"),
  activePaneId: "a",
  position: 0,
  createdAt: 1,
  updatedAt: 1,
};

const saved = vi.fn<(record: WorkspaceRecord) => Promise<WorkspaceRecord>>();
const selected = () => useWorkspaceStore.getState().getWorkspace("w1");
const savedPanes = () => saved.mock.calls.map(([{ activePaneId }]) => activePaneId);

/** Keeps the queue busy, like ending the programs of another workspace does. */
function busy(): () => void {
  let done = () => {};
  void changeLayout(() => new Promise<void>((resolve) => (done = resolve)));
  return () => done();
}

beforeEach(() => {
  saved.mockReset().mockImplementation(async (next) => next);
  useWorkspaceStore.getState().setApi({ saveWorkspace: saved } as never);
  useWorkspaceStore.setState({
    activeWorkspaceId: "w1",
    workspaces: [{ ...record, initialized: true }],
  });
  useCloseRequestStore.getState().clear();
});

it("closes the pane the user went to, while that waits to be saved", async () => {
  const { result } = renderHook(() =>
    useCommandActions({
      setPaletteOpen: () => {},
      openTerminalsSearch: () => {},
    }),
  );
  await vi.waitFor(() => expect(currentPane("w1")).toBe("a"));
  const done = busy();
  await Promise.resolve();
  const going = activatePane("w1", "b");
  act(() => result.current.closePane());
  expect(useCloseRequestStore.getState().request).toMatchObject({
    kind: "terminal",
    sessionId: "b",
  });
  done();
  await act(() => going);
  expect(savedPanes()).toEqual(["b"]);
  expect(selected()?.activePaneId).toBe("b");
});

it("closes the pane that was just picked from a list, not the one before", () => {
  const { result } = renderHook(() =>
    useCommandActions({
      setPaletteOpen: () => {},
      openTerminalsSearch: () => {},
    }),
  );
  useUiStore.setState({ previewed: "c" });
  act(() => result.current.closePane());
  useUiStore.setState({ previewed: null });
  expect(useCloseRequestStore.getState().request).toMatchObject({
    sessionId: "c",
  });
});

it("shows the pane that is clicked, not the one that was picked before", async () => {
  useUiStore.setState({ previewed: "c" });
  const going = activatePane("w1", "b");
  expect(useUiStore.getState().previewed).toBeNull();
  await act(() => going);
});

it("puts a snippet into the pane the user went to", async () => {
  const insertIntoSession = vi.fn(async () => true);
  useSnippetStore.setState({
    refresh: async () => undefined,
    scanMakefile: async () => undefined,
    insertIntoSession,
    makefileTargets: [
      { name: "clean", command: "make clean", description: null },
    ],
  });
  render(
    <TooltipProvider>
      <SnippetsPanel projectId="p1" open onClose={() => {}} />
    </TooltipProvider>,
  );
  const done = busy();
  await Promise.resolve();
  useTerminalStore.getState().ensureSession("b", "p1");
  useTerminalStore.getState().markRunning("b", "/p1");
  const going = activatePane("w1", "b");
  fireEvent.click(screen.getByText("clean"));
  expect(insertIntoSession).toHaveBeenCalledWith("b", "make clean");
  done();
  await act(() => going);
});

it("takes the keyboard along when it goes back before that is saved", async () => {
  const focus = vi.fn();
  const find = vi
    .spyOn(runtime, "getDefaultTerminalRuntimeRegistryIfInitialized")
    .mockReturnValue({
      get: (id: string) => ({ focus: () => focus(id) }),
    } as never);
  const { result } = renderHook(() =>
    useCommandActions({
      setPaletteOpen: () => {},
      openTerminalsSearch: () => {},
    }),
  );
  const done = busy();
  await Promise.resolve();
  // The click gave the keyboard to b; a is still the saved one.
  const going = activatePane("w1", "b");
  const back = result.current.focusNeighborPane("left");
  done();
  await act(async () => {
    await Promise.all([going, back]);
  });
  expect(saved).not.toHaveBeenCalled();
  expect(currentPane("w1")).toBe("a");
  expect(focus).toHaveBeenLastCalledWith("a");
  find.mockRestore();
});

it("saves only the last of several selections", async () => {
  const done = busy();
  await Promise.resolve();
  const all = ["b", "c"].map((pane) => activatePane("w1", pane));
  expect(currentPane("w1")).toBe("c");
  done();
  await Promise.all(all);
  expect(savedPanes()).toEqual(["c"]);
});

it("never shows an earlier selection that was being saved", async () => {
  let finish = () => {};
  saved.mockImplementationOnce(
    (next) => new Promise((resolve) => (finish = () => resolve(next))),
  );
  const shown: (string | null | undefined)[] = [];
  const unsubscribe = useWorkspaceStore.subscribe(() =>
    shown.push(selected()?.activePaneId),
  );
  const first = activatePane("w1", "b");
  await vi.waitFor(() => expect(saved).toHaveBeenCalledOnce());
  const back = activatePane("w1", "a");
  finish();
  await Promise.all([first, back]);
  unsubscribe();
  expect(shown).not.toContain("b");
  // The file has the other one by then.
  expect(savedPanes()).toEqual(["b", "a"]);
  expect(currentPane("w1")).toBe("a");
});

it("forgets a selection that is gone or could not be saved", async () => {
  const done = busy();
  await Promise.resolve();
  const going = activatePane("w1", "b");
  useWorkspaceStore.getState().upsertWorkspace({
    ...record,
    rootJson: root("a", "c"),
  });
  expect(currentPane("w1")).toBe("a");
  done();
  await going;
  expect(saved).not.toHaveBeenCalled();

  saved.mockRejectedValueOnce(new Error("disk full"));
  await expect(activatePane("w1", "c")).rejects.toThrow("disk full");
  expect(currentPane("w1")).toBe("a");
});
