import { act, cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useAttentionStore } from "@/features/notifications/attention";
import { createTerminalLeaf, type TerminalLeaf } from "@/features/panes/model";
import {
  resetSessionMemoryForTests,
  setSessionMemoryApi,
  useSessionMemory,
} from "@/features/sessions/sessionMemory";
import { useWorkspaceStore } from "@/features/workspaces/workspaceStore";
import { CloseTerminalDialog } from "./CloseTerminalDialog";
import { resetTerminalStoreForTests, useTerminalStore } from "./terminalStore";

const CLAUDE = "0b9d6a52-6c1e-4a53-9d0a-0f0c6f4f1a01";
const onConfirm = vi.fn();
const onStop = vi.fn();

function show(leaf: Partial<TerminalLeaf> = {}) {
  useWorkspaceStore.setState({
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
  render(
    <CloseTerminalDialog
      request={{
        kind: "terminal",
        sessionId: "t1",
        workspaceId: "w1",
        projectId: "p1",
        title: "Refund flow",
      }}
      onConfirm={onConfirm}
      onStop={onStop}
      onCancel={vi.fn()}
    />,
  );
}
function runClaude() {
  const store = useTerminalStore.getState();
  store.ensureSession("t1", "p1");
  store.markRunning("t1");
  store.setForegroundProcessTitle("t1", "Claude Code");
}

beforeEach(() => {
  vi.clearAllMocks();
  resetTerminalStoreForTests();
  resetSessionMemoryForTests();
  setSessionMemoryApi({ saveSetting: async () => undefined });
  useAttentionStore.setState({ programs: {} });
});
afterEach(cleanup);

describe("CloseTerminalDialog", () => {
  it("keeps its buttons in their places while the terminal ends", () => {
    useTerminalStore.getState().ensureSession("t1", "p1");
    show();
    const names = () =>
      screen.getAllByRole("button").map((button) => button.textContent);
    const before = names();
    act(() => useTerminalStore.getState().markClosing("t1"));
    expect(names()).toEqual(before);
    expect(screen.getByTestId("stop-terminal-confirm")).toBeDisabled();
  });

  it("offers to stop it or to close it for good", async () => {
    show();
    expect(screen.getByRole("alertdialog")).toHaveTextContent(
      /Refund flow.*starts it again later.*removed from the workspace/,
    );
    await userEvent.click(screen.getByRole("button", { name: "Stop" }));
    expect(onStop).toHaveBeenCalledOnce();
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it("closes only with the button that says so", async () => {
    show();
    await userEvent.click(
      screen.getByRole("button", { name: "Close for good" }),
    );
    expect(onConfirm).toHaveBeenCalledOnce();
    expect(onStop).not.toHaveBeenCalled();
  });

  it("says what becomes of a Claude that works", () => {
    runClaude();
    useSessionMemory.getState().remember("t1", { claude: CLAUDE });
    useAttentionStore.setState({
      programs: { t1: { state: "working", message: null, since: 0 } },
    });
    show();
    const dialog = screen.getByRole("alertdialog");
    expect(dialog).toHaveTextContent(
      /continues the Claude conversation later/,
    );
    expect(dialog).toHaveTextContent(/cut off what it does/);
    expect(dialog).not.toHaveTextContent(/not known which/);
  });

  it("warns when nobody knows which conversation it would lose", () => {
    runClaude();
    show();
    expect(screen.getByRole("alertdialog")).toHaveTextContent(
      /not known which conversation/,
    );
  });

  it.each<[string, () => void, Partial<TerminalLeaf>]>([
    [
      "is stopped already",
      () => useSessionMemory.getState().remember("t1", { stopped: true }),
      {},
    ],
    ["goes on in tmux", () => undefined, { tmuxSession: "work" }],
  ])("only closes one that %s", (_name, prepare, leaf) => {
    prepare();
    show(leaf);
    expect(screen.queryByTestId("stop-terminal-confirm")).toBeNull();
    expect(screen.getByRole("button", { name: "Close terminal" })).toBeVisible();
  });

  it("does not speak of a shell when none runs there", () => {
    useSessionMemory.getState().remember("t1", { stopped: true });
    show();
    const dialog = screen.getByRole("alertdialog");
    expect(dialog).toHaveTextContent(/nothing runs in it/);
    expect(dialog).not.toHaveTextContent(/shell process/);
  });

  it("no longer offers to stop one whose programs are ending", () => {
    runClaude();
    useTerminalStore.getState().markClosing("t1");
    show();
    expect(screen.queryByTestId("stop-terminal-confirm")).toBeNull();
  });
});
