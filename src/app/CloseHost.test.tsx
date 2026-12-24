import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createTerminalLeaf } from "@/features/panes/model";
import { useSettingsStore } from "@/features/settings/settingsStore";
import { useWorkspaceStore } from "@/features/workspaces/workspaceStore";
import type { SettingsApi } from "@/lib/tauri/settings";
import {
  resetCloseRequestStoreForTests,
  type CloseRequest,
  useCloseRequestStore,
} from "@/stores/closeRequestStore";
import { CloseHost } from "./CloseHost";

const { executeCloseMock, stopTerminalMock } = vi.hoisted(() => ({
  executeCloseMock: vi.fn(async () => {}),
  stopTerminalMock: vi.fn(async () => {}),
}));

vi.mock("@/stores/executeClose", () => ({
  executeClose: executeCloseMock,
  stopTerminal: stopTerminalMock,
}));

describe("CloseHost confirmation preferences", () => {
  beforeEach(() => {
    executeCloseMock.mockClear();
    stopTerminalMock.mockClear();
    resetCloseRequestStoreForTests();
    useWorkspaceStore.setState({
      workspaces: [
        {
          id: "workspace-1",
          projectId: "project-1",
          name: "Main",
          rootJson: JSON.stringify(createTerminalLeaf("terminal-1")),
          activePaneId: "terminal-1",
          position: 0,
          createdAt: 0,
          updatedAt: 0,
          initialized: true,
        },
      ],
    });
    useSettingsStore.setState({
      confirmTerminalClose: true,
      confirmWorkspaceClose: true,
    });
  });

  it("closes a terminal without rendering a dialog when its confirmation is disabled", async () => {
    const request: CloseRequest = {
      kind: "terminal",
      sessionId: "terminal-1",
      workspaceId: "workspace-1",
      projectId: "project-1",
      title: "Local shell",
    };
    useSettingsStore.setState({ confirmTerminalClose: false });
    useCloseRequestStore.getState().requestClose(request);

    render(<CloseHost />);

    expect(
      screen.queryByTestId("close-terminal-dialog"),
    ).not.toBeInTheDocument();
    await waitFor(() => {
      expect(executeCloseMock).toHaveBeenCalledWith(request, {
        destroyWindow: undefined,
      });
    });
    expect(executeCloseMock).toHaveBeenCalledTimes(1);
  });

  it("closes a workspace without rendering a dialog when its confirmation is disabled", async () => {
    const request: CloseRequest = {
      kind: "workspace",
      workspaceId: "workspace-1",
      projectId: "project-1",
      name: "Backend",
      terminalIds: ["t1", "t2"],
    };
    useSettingsStore.setState({ confirmWorkspaceClose: false });
    useCloseRequestStore.getState().requestClose(request);

    render(<CloseHost />);

    expect(
      screen.queryByTestId("close-workspace-dialog"),
    ).not.toBeInTheDocument();
    await waitFor(() => {
      expect(executeCloseMock).toHaveBeenCalledWith(request, {
        destroyWindow: undefined,
      });
    });
    expect(executeCloseMock).toHaveBeenCalledTimes(1);
  });

  it("asks about a workspace that changed, whatever the setting", () => {
    useSettingsStore.setState({ confirmWorkspaceClose: false });
    useCloseRequestStore.getState().requestClose({
      kind: "workspace",
      workspaceId: "workspace-1",
      projectId: "project-1",
      name: "Main",
      terminalIds: ["t1", "t2"],
      changed: true,
    });
    render(<CloseHost />);
    expect(screen.getByTestId("close-workspace-dialog")).toBeVisible();
    expect(executeCloseMock).not.toHaveBeenCalled();
  });

  it("says when quitting ends nothing", () => {
    const request = {
      kind: "application",
      terminalIds: ["t1", "t2"],
      projectCount: 1,
      workspaceCount: 1,
    } as const satisfies CloseRequest;
    useCloseRequestStore.getState().requestClose({ ...request, terminalIds: [] });
    const { rerender } = render(<CloseHost />);
    expect(screen.getByText(/No terminal is running/)).toBeVisible();
    act(() =>
      useCloseRequestStore
        .getState()
        .requestClose({ ...request, terminalIds: ["t1", "t2"] }),
    );
    rerender(<CloseHost />);
    expect(screen.getByText(/2 terminals/)).toBeVisible();
  });

  it("stops a terminal instead of closing it", async () => {
    const request: CloseRequest = {
      kind: "terminal",
      sessionId: "terminal-1",
      workspaceId: "workspace-1",
      projectId: "project-1",
      title: "Local shell",
      // Chosen in a menu: a question even when X asks none.
      stops: true,
    };
    useSettingsStore.setState({ confirmTerminalClose: false });
    useCloseRequestStore.getState().requestClose(request);
    render(<CloseHost />);
    expect(executeCloseMock).not.toHaveBeenCalled();
    await userEvent.click(screen.getByTestId("stop-terminal-confirm"));
    expect(stopTerminalMock).toHaveBeenCalledExactlyOnceWith("terminal-1");
    expect(executeCloseMock).not.toHaveBeenCalled();
    expect(useCloseRequestStore.getState().request).toBeNull();
  });

  it("disables only workspace confirmations when the workspace dialog choice is confirmed", async () => {
    const api: SettingsApi = {
      saveProfile: vi.fn(async (profile) => profile),
      deleteProfile: vi.fn(async () => {}),
      saveSetting: vi.fn(async () => {}),
    };
    const request: CloseRequest = {
      kind: "workspace",
      workspaceId: "workspace-1",
      projectId: "project-1",
      name: "Backend",
      terminalIds: ["t1", "t2"],
    };
    useSettingsStore.getState().setApi(api);
    useCloseRequestStore.getState().requestClose(request);
    const user = userEvent.setup();

    render(<CloseHost />);

    await user.click(
      screen.getByRole("checkbox", { name: /don't ask again/i }),
    );
    await user.click(screen.getByTestId("close-workspace-confirm"));

    await waitFor(() => {
      expect(api.saveSetting).toHaveBeenCalledWith(
        "confirmClose.workspace",
        false,
      );
    });
    expect(useSettingsStore.getState().confirmWorkspaceClose).toBe(false);
    expect(useSettingsStore.getState().confirmTerminalClose).toBe(true);
    expect(executeCloseMock).toHaveBeenCalledWith(request, {
      destroyWindow: undefined,
    });
  });
});
