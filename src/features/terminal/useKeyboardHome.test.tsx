import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { OverlayMark, useOverlays } from "@/components/ui/overlay-mark";
import { createTerminalLeaf } from "@/features/panes/model";
import { useWorkspaceStore } from "@/features/workspaces/workspaceStore";
import {
  getDefaultTerminalRuntimeRegistry,
  resetDefaultTerminalRuntimeRegistryForTests,
} from "./runtime";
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
  getDefaultTerminalRuntimeRegistry(() => ({
    open: vi.fn(),
    write: vi.fn(),
    focus,
    fit: vi.fn(),
    dispose: vi.fn(),
  })).acquire("t").attach(document.createElement("div"));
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
