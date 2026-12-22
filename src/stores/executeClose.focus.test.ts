import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PtyApi } from "@/lib/tauri/pty";
import type {
  WorkspaceRecord,
  WorkspaceView,
} from "@/lib/tauri/contracts";
import { createTerminalLeaf } from "@/features/panes/model";
import { addTerminal } from "@/features/sessions/sessionActions";
import { useUiStore } from "@/features/ui/uiStore";
import { useWorkspaceStore } from "@/features/workspaces/workspaceStore";
import { executeClose } from "./executeClose";

function view(overrides: Partial<WorkspaceView> = {}): WorkspaceView {
  return {
    id: "ws-1",
    projectId: "p1",
    name: "Workspace 1",
    rootJson: JSON.stringify({
      type: "split",
      id: "s-1",
      direction: "row",
      children: [createTerminalLeaf("t-1"), createTerminalLeaf("t-2")],
      sizes: [50, 50],
    }),
    activePaneId: "t-1",
    position: 0,
    createdAt: 0,
    updatedAt: 0,
    initialized: true,
    ...overrides,
  };
}

const fakePtyApi: PtyApi = {
  openPty: vi.fn(async () => {
    throw new Error("not used");
  }),
  writePty: vi.fn(async () => undefined),
  ackPty: vi.fn(async () => undefined),
  resizePty: vi.fn(async () => undefined),
  closePty: vi.fn(async () => undefined),
  restartPty: vi.fn(async () => {
    throw new Error("not used");
  }),
  listPtyStates: vi.fn(async () => []),
  validateCwd: vi.fn(async (path: string) => path),
};

const fakeRegistry = { delete: vi.fn() };

describe("executeClose focus cleanup", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useUiStore.setState({ focusedPanes: {} });
    useWorkspaceStore.setState({
      workspaces: [view()],
      saveWorkspace: vi.fn(async (w: WorkspaceRecord) => ({
        ...w,
        initialized: true,
      })),
      removeWorkspace: vi.fn(async () => undefined),
    });
  });

  it("clears focus when the focused pane is closed", async () => {
    useUiStore.getState().setFocusedPane("ws-1", "t-1");
    await executeClose(
      {
        kind: "terminal",
        sessionId: "t-1",
        workspaceId: "ws-1",
        projectId: "p1",
        title: "Shell",
        terminalCount: 1,
      },
      { ptyApi: fakePtyApi, registry: fakeRegistry },
    );
    expect(useUiStore.getState().focusedPanes["ws-1"]).toBeNull();
  });

  it("keeps focus when a different pane is closed", async () => {
    useUiStore.getState().setFocusedPane("ws-1", "t-2");
    await executeClose(
      {
        kind: "terminal",
        sessionId: "t-1",
        workspaceId: "ws-1",
        projectId: "p1",
        title: "Shell",
        terminalCount: 1,
      },
      { ptyApi: fakePtyApi, registry: fakeRegistry },
    );
    expect(useUiStore.getState().focusedPanes["ws-1"]).toBe("t-2");
  });

  it("drops the workspace entry when the workspace is closed", async () => {
    useUiStore.getState().setFocusedPane("ws-1", "t-1");
    await executeClose(
      {
        kind: "workspace",
        workspaceId: "ws-1",
        projectId: "p1",
        name: "Workspace 1",
        terminalCount: 2,
      },
      { ptyApi: fakePtyApi, registry: fakeRegistry },
    );
    expect(useUiStore.getState().focusedPanes["ws-1"]).toBeUndefined();
  });

  it("lets no terminal start in a workspace that is closing", async () => {
    let finish = () => {};
    vi.mocked(fakePtyApi.closePty).mockImplementationOnce(
      () => new Promise<void>((resolve) => (finish = resolve)),
    );
    const removeWorkspace = vi.fn(async (id: string) =>
      useWorkspaceStore.setState((s) => ({
        workspaces: s.workspaces.filter((w) => w.id !== id),
      })),
    );
    useWorkspaceStore.setState({ removeWorkspace });
    const closing = executeClose(
      {
        kind: "workspace",
        workspaceId: "ws-1",
        projectId: "p1",
        name: "Workspace 1",
        terminalCount: 2,
      },
      { ptyApi: fakePtyApi, registry: fakeRegistry },
    );
    const added = addTerminal("ws-1", { leaf: { initialCwd: "/x" } });
    await vi.waitFor(() => expect(fakePtyApi.closePty).toHaveBeenCalled());
    expect(useUiStore.getState().closingWorkspaces).toEqual(["ws-1"]);
    finish();
    await closing;
    expect(await added).toBeNull();
    expect(useWorkspaceStore.getState().saveWorkspace).not.toHaveBeenCalled();
    expect(useUiStore.getState().closingWorkspaces).toEqual([]);
  });

  it("starts a shell again after the user closes the last terminal", async () => {
    useWorkspaceStore.setState({
      workspaces: [view({ rootJson: JSON.stringify(createTerminalLeaf("t-1")) })],
    });
    useUiStore.getState().keepWorkspaceEmpty("ws-1");
    await executeClose(
      {
        kind: "terminal",
        sessionId: "t-1",
        workspaceId: "ws-1",
        projectId: "p1",
        title: "Shell",
        terminalCount: 1,
      },
      { ptyApi: fakePtyApi, registry: fakeRegistry },
    );
    expect(useUiStore.getState().keptEmpty).toEqual({});
  });
});
