import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/components/ui/tooltip";
import { findTerminal } from "@/features/notifications/findTerminal";
import { createTerminalLeaf, type PaneNode } from "@/features/panes/model";
import { useSessionMemory } from "@/features/sessions/sessionMemory";
import { useTerminalStore } from "@/features/terminal/terminalStore";
import { useUiStore } from "@/features/ui/uiStore";
import { WorkspaceArea } from "@/features/workspaces/WorkspaceArea";
import type { WorkspaceView } from "@/lib/tauri/contracts";

vi.mock("@/features/terminal/TerminalPane", () => ({
  TerminalPane: ({
    sessionId,
    focused,
  }: {
    sessionId: string;
    focused: boolean;
  }) => (
    <div data-testid={`terminal-${sessionId}`} data-keyboard={focused} />
  ),
}));

const split = (id: string, children: PaneNode[]): PaneNode => ({
  type: "split",
  id,
  direction: "row",
  sizes: children.map(() => 100 / children.length),
  children,
});
const workspace = (
  id: string,
  root: PaneNode,
  activePaneId: string,
  initialized = true,
): WorkspaceView => ({
  id,
  projectId: "shop",
  name: id,
  rootJson: JSON.stringify(root),
  activePaneId,
  position: 0,
  createdAt: 0,
  updatedAt: 0,
  initialized,
});
const workspaces = [
  workspace("w1", createTerminalLeaf("a"), "a"),
  workspace(
    "w2",
    split("s", [
      createTerminalLeaf("b"),
      createTerminalLeaf("c"),
      { ...createTerminalLeaf("d"), hidden: true },
      { ...createTerminalLeaf("late"), hidden: true },
    ]),
    "b",
  ),
  workspace("w3", createTerminalLeaf("e"), "e", false),
];

beforeEach(() => {
  for (const id of ["a", "b", "c", "d"]) {
    useTerminalStore.getState().ensureSession(id, "shop");
  }
  useUiStore.setState({ finderOpen: true, focusedPanes: {} });
});
afterEach(() => {
  cleanup();
  useTerminalStore.setState({ sessions: {} });
  useUiStore.setState({ finderOpen: false, previewed: null, focusedPanes: {} });
});

const area = (previewed: string | null) => {
  const found = previewed ? findTerminal(workspaces, previewed) : null;
  return (
    <TooltipProvider>
      <WorkspaceArea
        projectId="shop"
        workspaces={workspaces}
        activeWorkspaceId={found?.workspace.id ?? "w1"}
        previewed={found}
      />
    </TooltipProvider>
  );
};
const show = (previewed: string | null) => {
  act(() => useUiStore.setState({ previewed }));
  return area(previewed);
};
const selected = () =>
  [...document.querySelectorAll('[data-active-pane="true"]')].map((pane) =>
    pane.getAttribute("data-pane-id"),
  );
const onScreen = () =>
  [...document.querySelectorAll("[data-pane-id]")]
    .filter((pane) => !pane.closest(".hidden"))
    .map((pane) => pane.getAttribute("data-pane-id"));

it("shows a terminal where it is, and then what was there before", () => {
  const { rerender } = render(show("c"));
  expect(onScreen()).toEqual(["b", "c"]);
  expect(selected()).toEqual(["c"]);
  expect(screen.getByTestId("pane-leaf-c")).toHaveAttribute("data-previewed");
  rerender(show(null));
  expect(onScreen()).toEqual(["a"]);
  expect(selected()).toEqual(["a"]);
});

it("shows one that is not on screen there alone, so that no other is resized", () => {
  const { rerender } = render(show("d"));
  expect(onScreen()).toEqual(["d"]);
  expect(selected()).toEqual(["d"]);
  act(() => useUiStore.setState({ focusedPanes: { w2: "b" } }));
  rerender(show("c"));
  expect(onScreen()).toEqual(["c"]);
  rerender(show("b"));
  expect(onScreen()).toEqual(["b"]);
  // Nothing of it is kept.
  expect(useUiStore.getState().focusedPanes).toEqual({ w2: "b" });
  expect(screen.queryByTestId("terminal-d")).toBeNull();
});

it("starts no shell for a look", () => {
  const { rerender } = render(show("e"));
  expect(screen.getByText("This terminal has not started yet")).toBeVisible();
  expect(screen.queryByTestId("terminal-e")).toBeNull();
  rerender(show("late"));
  expect(screen.getByText("This terminal has not started yet")).toBeVisible();
  expect(screen.queryByTestId("terminal-late")).toBeNull();
  expect(onScreen()).toEqual([]);
});

it("shows that one is stopped, without starting it or its neighbours", () => {
  useSessionMemory.setState({ entries: { e: { stopped: true } } });
  render(show("e"));
  expect(screen.queryByText("This terminal has not started yet")).toBeNull();
  expect(screen.getByTestId("terminal-e")).toBeInTheDocument();
  expect(onScreen()).toEqual(["e"]);
  expect(useTerminalStore.getState().sessions.e).toBeUndefined();
  useSessionMemory.setState({ entries: {} });
});

it("shows a running one alone where nothing else has started", () => {
  act(() => useTerminalStore.getState().ensureSession("moved", "shop"));
  const asleep = workspace(
    "w4",
    split("s4", [createTerminalLeaf("moved"), createTerminalLeaf("asleep")]),
    "asleep",
    false,
  );
  act(() => useUiStore.setState({ previewed: "moved" }));
  render(
    <TooltipProvider>
      <WorkspaceArea
        projectId="shop"
        workspaces={[...workspaces, asleep]}
        activeWorkspaceId="w4"
        previewed={findTerminal([asleep], "moved")}
      />
    </TooltipProvider>,
  );
  expect(onScreen()).toEqual(["moved"]);
  expect(screen.getByTestId("terminal-moved")).toBeInTheDocument();
  expect(screen.queryByTestId("terminal-asleep")).toBeNull();
  expect(screen.queryByText("This terminal has not started yet")).toBeNull();
});

it("leaves the keyboard to the field while it is open", () => {
  render(show("c"));
  expect(screen.getByTestId("terminal-c")).toHaveAttribute("data-keyboard", "false");
  act(() => useUiStore.setState({ finderOpen: false }));
  expect(screen.getByTestId("terminal-c")).toHaveAttribute("data-keyboard", "true");
});
