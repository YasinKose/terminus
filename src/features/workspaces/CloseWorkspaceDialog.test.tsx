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
import {
  resetTerminalStoreForTests,
  useTerminalStore,
} from "@/features/terminal/terminalStore";
import { CloseWorkspaceDialog } from "./CloseWorkspaceDialog";
import { useWorkspaceStore } from "./workspaceStore";

const CLAUDE = "0b9d6a52-6c1e-4a53-9d0a-0f0c6f4f1a01";
const onConfirm = vi.fn();
const onStop = vi.fn();
const dialog = () => screen.getByRole("alertdialog");
const stopButton = () => screen.queryByRole("button", { name: "Stop all" });

function show(leaves: TerminalLeaf[], terminalIds = leaves.map(({ id }) => id)) {
  useWorkspaceStore.setState({
    workspaces: [
      {
        id: "w1",
        projectId: "p1",
        name: "Backend",
        rootJson: leaves.length
          ? JSON.stringify({
              type: "split",
              id: "split",
              direction: "row",
              children: leaves,
              sizes: leaves.map(() => 100 / leaves.length),
            })
          : null,
        activePaneId: null,
        position: 0,
        createdAt: 0,
        updatedAt: 0,
        initialized: true,
      },
    ],
  });
  render(
    <CloseWorkspaceDialog
      request={{
        kind: "workspace",
        workspaceId: "w1",
        projectId: "p1",
        name: "Backend",
        terminalIds,
      }}
      onConfirm={onConfirm}
      onStop={onStop}
      onCancel={vi.fn()}
    />,
  );
}

function runClaude(id: string, isWorking = false) {
  const store = useTerminalStore.getState();
  store.ensureSession(id, "p1");
  store.markRunning(id);
  store.setForegroundProcessTitle(id, "Claude Code");
  if (!isWorking) return;
  useAttentionStore.setState(({ programs }) => ({
    programs: { ...programs, [id]: { state: "working", message: null, since: 0 } },
  }));
}

beforeEach(() => {
  vi.clearAllMocks();
  resetTerminalStoreForTests();
  resetSessionMemoryForTests();
  setSessionMemoryApi({ saveSetting: async () => undefined });
  useAttentionStore.setState({ programs: {} });
});
afterEach(cleanup);

describe("CloseWorkspaceDialog", () => {
  it("offers to stop all or to close it for good", async () => {
    show([createTerminalLeaf("t1"), createTerminalLeaf("t2", { hidden: true })]);
    expect(dialog()).toHaveTextContent(/Backend.*2 terminals/);
    expect(dialog()).toHaveTextContent(/workspace and its terminals are removed/i);
    expect(screen.queryByRole("checkbox")).toBeNull();
    await userEvent.click(stopButton()!);
    expect(onStop).toHaveBeenCalledOnce();
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it("closes it for good", async () => {
    show([createTerminalLeaf("t1")]);
    await userEvent.click(screen.getByTestId("close-workspace-confirm"));
    expect(onConfirm).toHaveBeenCalledExactlyOnceWith();
    expect(onStop).not.toHaveBeenCalled();
  });

  it("says in how many Claude works, and in how many it is not known", () => {
    useSessionMemory.setState({ entries: { t1: { claude: CLAUDE } } });
    runClaude("t1", true);
    runClaude("t2", true);
    runClaude("t3");
    show(["t1", "t2", "t3", "t4"].map((id) => createTerminalLeaf(id)));
    expect(dialog()).toHaveTextContent(
      "Claude is working in 2 terminals right now.",
    );
    expect(dialog()).toHaveTextContent(
      "For 2 terminals it is not known which conversation",
    );
    expect(dialog()).toHaveTextContent(/continues the Claude conversation/);
  });

  it("warns about nothing when there is nothing to warn about", () => {
    show([createTerminalLeaf("t1")]);
    expect(dialog()).not.toHaveTextContent(/right now|not known|tmux/);
    expect(dialog()).not.toHaveTextContent(/Claude/);
  });

  it("says what goes on in tmux and what is stopped already", () => {
    useSessionMemory.setState({ entries: { t2: { stopped: true } } });
    show([
      createTerminalLeaf("t1"),
      createTerminalLeaf("t2"),
      createTerminalLeaf("t3", { tmuxSession: "work" }),
    ]);
    expect(dialog()).toHaveTextContent("1 terminal is attached to tmux");
    expect(stopButton()).toBeVisible();
  });

  it("only offers to close when nothing can be stopped", () => {
    show([createTerminalLeaf("t1", { tmuxSession: "work" })]);
    expect(stopButton()).toBeNull();
    expect(dialog()).toHaveTextContent("Close workspace?");
  });

  it("says that nothing runs when all are stopped", () => {
    useSessionMemory.setState({
      entries: { t1: { stopped: true }, t2: { stopped: true } },
    });
    show([createTerminalLeaf("t1"), createTerminalLeaf("t2")]);
    expect(stopButton()).toBeNull();
    expect(dialog()).toHaveTextContent(/Nothing runs in its 2 terminals/);
  });

  it("does not offer to stop what is ending already", () => {
    useTerminalStore.getState().ensureSession("t1", "p1");
    useTerminalStore.getState().markClosing("t1");
    show([createTerminalLeaf("t1")]);
    expect(stopButton()).toBeNull();
  });

  it("keeps its buttons in their places while the terminals end", async () => {
    useTerminalStore.getState().ensureSession("t1", "p1");
    show([createTerminalLeaf("t1")]);
    const names = () =>
      screen.getAllByRole("button").map((button) => button.textContent);
    const before = names();
    act(() => useTerminalStore.getState().markClosing("t1"));
    expect(names()).toEqual(before);
    expect(stopButton()).toBeDisabled();
    act(() => useSessionMemory.getState().remember("t1", { stopped: true }));
    expect(names()).toEqual(before);
    await userEvent.click(stopButton()!);
    expect(onStop).not.toHaveBeenCalled();
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it("warns only about what would be stopped, and only of Claude at work", () => {
    useSessionMemory.setState({ entries: { t1: { stopped: true } } });
    ["t1", "t2", "t3"].forEach((id) => runClaude(id, true));
    useTerminalStore.getState().removeSession("t1");
    useTerminalStore.getState().setForegroundProcessTitle("t3", "Codex");
    show([
      createTerminalLeaf("t1"),
      createTerminalLeaf("t2", { tmuxSession: "work" }),
      createTerminalLeaf("t3"),
    ]);
    expect(stopButton()).toBeEnabled();
    expect(dialog()).not.toHaveTextContent(/right now|not known/);
  });

  it("does not count one that is gone by now", () => {
    show([createTerminalLeaf("t1", { tmuxSession: "work" })], ["t0", "t1"]);
    expect(dialog()).toHaveTextContent("This will terminate 1 terminal.");
  });

  it("counts only what the user is asked about", () => {
    show([createTerminalLeaf("t1"), createTerminalLeaf("t2")], ["t1"]);
    expect(dialog()).toHaveTextContent(/1 terminal(?!s)/);
  });
});
