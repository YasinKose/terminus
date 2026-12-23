import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OverlayMark } from "@/components/ui/overlay-mark";
import { useProjectStore } from "@/features/projects/projectStore";
import { useSettingsStore } from "@/features/settings/settingsStore";
import { useSourcePreviewStore } from "@/features/source-preview/sourcePreviewStore";
import { useUiStore } from "@/features/ui/uiStore";
import { activatePane, changeLayout } from "@/features/workspaces/layout";
import { useWorkspaceStore } from "@/features/workspaces/workspaceStore";
import {
  forgetTerminal,
  markPaneSeen,
  reportProgramStatus,
  resetAttentionForTests,
  setNotificationsApi,
  signalAttention,
  signalBell,
  useAttentionStore,
} from "./attention";
import { NotificationHost, SEEN_AFTER_MS } from "./NotificationHost";
import { openTerminal } from "./openTerminal";

const notify = vi.fn(async () => undefined);
const waiting = () => useAttentionStore.getState().waiting;
const report = (sessionId: string, payload: string) =>
  reportProgramStatus(sessionId, { type: "report", payload });

function leaf(id: string, titleOverride: string | null = null) {
  return { type: "terminal" as const, id, profileId: null, titleOverride };
}

beforeEach(() => {
  vi.useFakeTimers();
  notify.mockClear();
  resetAttentionForTests();
  setNotificationsApi({ notify });
  useSettingsStore.setState({
    settingsOpen: false,
    notificationMode: "unfocused",
    notifyBlocked: true,
    notifyFinished: true,
  });
  useSourcePreviewStore.setState({ active: false });
  useUiStore.setState({ focusedPanes: {} });
  const base = { position: 0, createdAt: 0, updatedAt: 0, initialized: true };
  useProjectStore.setState({
    activeProjectId: "p1",
    projects: [
      {
        id: "p1",
        displayName: "Shop",
        canonicalPath: "/shop",
        color: "#fff",
        lastActiveWorkspaceId: "w1",
        createdAt: 0,
        updatedAt: 0,
      },
    ] as never,
  });
  useWorkspaceStore.setState({
    activeWorkspaceId: "w1",
    workspaces: [
      {
        ...base,
        id: "w1",
        projectId: "p1",
        name: "Main",
        activePaneId: "a",
        rootJson: JSON.stringify({
          type: "split",
          id: "s",
          direction: "row",
          sizes: [50, 50],
          children: [leaf("a"), leaf("b", "Server")],
        }),
      },
      {
        ...base,
        id: "w2",
        projectId: "p1",
        name: "Second",
        activePaneId: "c",
        rootJson: JSON.stringify(leaf("c")),
      },
    ],
  });
  useAttentionStore.setState({ windowActive: true });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("when to notify", () => {
  it("stays quiet about the selected pane of the active window", () => {
    signalAttention("a", "finished");
    expect(notify).not.toHaveBeenCalled();
    expect(waiting()).toEqual({});
  });

  it("notifies about the selected pane while another app is in front", () => {
    useAttentionStore.setState({ windowActive: false });
    signalAttention("a", "finished");
    expect(notify).toHaveBeenCalledTimes(1);
    expect(waiting()).toEqual({ a: "finished" });
  });

  it("names the project, workspace and pane", () => {
    signalAttention("b", "blocked");
    expect(notify).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionId: "b",
        reason: "blocked",
        body: "Shop · Main · Server",
      }),
    );
  });

  it.each([
    ["another pane", () => undefined, "b"],
    ["the selected pane of a hidden workspace", () => undefined, "c"],
    [
      "a pane behind the settings",
      () => useSettingsStore.setState({ settingsOpen: true }),
      "a",
    ],
    [
      "a pane behind the source preview",
      () => useSourcePreviewStore.setState({ active: true }),
      "a",
    ],
    [
      "a pane behind a maximised one",
      () => useUiStore.setState({ focusedPanes: { w1: "b" } }),
      "a",
    ],
  ])("notifies about %s", (_name, arrange, sessionId) => {
    arrange();
    signalAttention(sessionId, "finished");
    expect(notify).toHaveBeenCalledTimes(1);
  });

  it("always notifies when asked to, without marking a watched pane", () => {
    useSettingsStore.setState({ notificationMode: "always" });
    signalAttention("a", "finished");
    expect(notify).toHaveBeenCalledTimes(1);
    expect(waiting()).toEqual({});
  });

  it("keeps the bell icon when notifications are off", () => {
    useSettingsStore.setState({ notificationMode: "off" });
    signalAttention("b", "blocked");
    expect(notify).not.toHaveBeenCalled();
    expect(waiting()).toEqual({ b: "blocked" });
  });

  it("follows the choice per event", () => {
    useSettingsStore.setState({ notifyFinished: false });
    signalAttention("b", "finished");
    signalAttention("b", "failed");
    expect(notify).not.toHaveBeenCalled();
    signalAttention("b", "blocked");
    expect(notify).toHaveBeenCalledTimes(1);
    useSettingsStore.setState({ notifyBlocked: false });
    signalAttention("c", "blocked");
    expect(notify).toHaveBeenCalledTimes(1);
  });

  it("never turns a plain bell into a notification", () => {
    signalBell("b");
    expect(notify).not.toHaveBeenCalled();
    expect(waiting()).toEqual({ b: "notice" });
  });
});

describe("what a pane waits for", () => {
  it("is not hidden by a later bell", () => {
    signalAttention("b", "blocked");
    signalBell("b");
    expect(waiting()).toEqual({ b: "blocked" });
  });

  it("follows the program status", () => {
    report("b", "state=blocked");
    expect(waiting()).toEqual({ b: "blocked" });
    report("b", "state=working");
    expect(waiting()).toEqual({});
    report("b", "state=done");
    reportProgramStatus("b", { type: "prompt" });
    expect(waiting()).toEqual({ b: "finished" });
  });

  it("stays seen when another part of the program stops waiting", () => {
    report("b", "state=done:id=one");
    markPaneSeen("b");
    report("b", "state=blocked:id=two");
    report("b", "state=clear:id=two");
    expect(waiting()).toEqual({});
    expect(notify).toHaveBeenCalledTimes(2);
  });

  it("reports finished work while another part still waits", () => {
    useSettingsStore.setState({ notifyBlocked: false });
    report("b", "state=blocked:id=one");
    report("b", "state=done:id=two");
    expect(waiting()).toEqual({ b: "blocked" });
    expect(notify).toHaveBeenCalledTimes(1);
  });

  it("does not turn a flood of reports into a flood of notifications", () => {
    for (let n = 0; n < 500; n += 1) {
      signalAttention("b", "notice");
      report("b", "state=blocked");
      report("b", "state=working");
    }
    expect(notify).toHaveBeenCalledTimes(2);
    vi.advanceTimersByTime(3000);
    report("b", "state=blocked");
    expect(notify).toHaveBeenCalledTimes(3);
  });

  it("ignores output that is parsed after the terminal was closed", () => {
    report("closed", "state=blocked");
    expect(waiting()).toEqual({});
    expect(notify).not.toHaveBeenCalled();
  });

  it("is forgotten with the terminal", () => {
    report("b", "state=blocked");
    forgetTerminal("b");
    expect(waiting()).toEqual({});
    report("b", "state=blocked");
    expect(notify).toHaveBeenCalledTimes(2);
  });
});

describe("seeing a pane", () => {
  it("takes a moment, not just switching to the window", () => {
    useAttentionStore.setState({ windowActive: false });
    render(<NotificationHost />);
    act(() => signalAttention("a", "finished"));
    act(() => useAttentionStore.setState({ windowActive: true }));
    act(() => vi.advanceTimersByTime(SEEN_AFTER_MS - 1));
    expect(waiting()).toEqual({ a: "finished" });
    act(() => useAttentionStore.setState({ windowActive: false }));
    act(() => vi.advanceTimersByTime(SEEN_AFTER_MS * 2));
    expect(waiting()).toEqual({ a: "finished" });
    act(() => useAttentionStore.setState({ windowActive: true }));
    act(() => vi.advanceTimersByTime(SEEN_AFTER_MS));
    expect(waiting()).toEqual({});
  });

  it("does not happen behind a dialog", () => {
    render(<NotificationHost />);
    const dialog = render(<OverlayMark />);
    act(() => signalAttention("a", "finished"));
    act(() => vi.advanceTimersByTime(SEEN_AFTER_MS * 2));
    expect(waiting()).toEqual({ a: "finished" });
    dialog.unmount();
    act(() => vi.advanceTimersByTime(SEEN_AFTER_MS));
    expect(waiting()).toEqual({});
  });

  it("leaves visible but unselected panes marked", () => {
    render(<NotificationHost />);
    act(() => signalAttention("b", "finished"));
    act(() => vi.advanceTimersByTime(SEEN_AFTER_MS * 5));
    expect(waiting()).toEqual({ b: "finished" });
  });

  it("does not answer a question", () => {
    report("b", "state=blocked");
    markPaneSeen("b");
    expect(waiting()).toEqual({ b: "blocked" });
    report("b", "state=working");
    expect(waiting()).toEqual({});
    expect(useAttentionStore.getState().programs.b?.state).toBe("working");
  });

  it("shows a question of the selected pane without notifying", () => {
    report("a", "state=blocked");
    expect(waiting()).toEqual({ a: "blocked" });
    expect(notify).not.toHaveBeenCalled();
  });

  it("is immediate when the user clicks into it", () => {
    signalAttention("b", "finished");
    markPaneSeen("b");
    expect(waiting()).toEqual({});
  });
});

describe("openTerminal", () => {
  it("selects the workspace and pane and leaves a maximised pane", async () => {
    const selectWorkspace = vi.fn(async (_project: string, id: string) => {
      useWorkspaceStore.setState({ activeWorkspaceId: id });
    });
    const saveWorkspace = vi.fn(async (record: unknown) => record as never);
    useProjectStore.setState({ selectWorkspace });
    useWorkspaceStore.setState({ activeWorkspaceId: "w2", saveWorkspace });
    useUiStore.setState({ focusedPanes: { w1: "a" } });
    useSettingsStore.setState({ settingsOpen: true });

    await openTerminal("b");

    expect(selectWorkspace).toHaveBeenCalledWith("p1", "w1");
    expect(saveWorkspace).toHaveBeenCalledWith(
      expect.objectContaining({ id: "w1", activePaneId: "b" }),
    );
    expect(useUiStore.getState().focusedPanes.w1).toBeNull();
    expect(useSettingsStore.getState().settingsOpen).toBe(false);
  });

  it("ignores a terminal that was closed meanwhile", async () => {
    const selectWorkspace = vi.fn(async () => undefined);
    useProjectStore.setState({ selectWorkspace });
    await openTerminal("gone");
    expect(selectWorkspace).not.toHaveBeenCalled();
  });

  it("follows a terminal that is being moved", async () => {
    const selectWorkspace = vi.fn(async () => undefined);
    const saveWorkspace = vi.fn(async (record: unknown) => record as never);
    useProjectStore.setState({ selectWorkspace });
    useWorkspaceStore.setState({ saveWorkspace });
    const move = () =>
      useWorkspaceStore.setState((state) => ({
        workspaces: state.workspaces.map((workspace) => ({
          ...workspace,
          rootJson: JSON.stringify(leaf(workspace.id === "w1" ? "a" : "b")),
        })),
      }));
    void changeLayout(async () => move());
    await openTerminal("b");
    expect(selectWorkspace).toHaveBeenCalledExactlyOnceWith("p1", "w2");
    expect(saveWorkspace).toHaveBeenCalledWith(
      expect.objectContaining({ id: "w2", activePaneId: "b" }),
    );
  });

  it("looks again when it was moved while its workspace opened", async () => {
    const saveWorkspace = vi.fn(async (record: unknown) => record as never);
    useWorkspaceStore.setState({ saveWorkspace });
    const selectWorkspace = vi.fn(async () => {
      useWorkspaceStore.setState((state) => ({
        workspaces: state.workspaces.map((workspace) => ({
          ...workspace,
          rootJson: JSON.stringify(leaf(workspace.id === "w1" ? "a" : "b")),
        })),
      }));
    });
    useProjectStore.setState({ selectWorkspace });
    await openTerminal("b");
    expect(selectWorkspace).toHaveBeenLastCalledWith("p1", "w2");
    expect(saveWorkspace).toHaveBeenLastCalledWith(
      expect.objectContaining({ id: "w2", activePaneId: "b" }),
    );
  });

  it("selects the pane before its workspace gets the keyboard", async () => {
    const order: string[] = [];
    useWorkspaceStore.setState({
      activeWorkspaceId: "w2",
      saveWorkspace: vi.fn(async (record) => {
        order.push(`pane ${record.activePaneId}`);
        return record as never;
      }),
    });
    useProjectStore.setState({
      selectWorkspace: vi.fn(async (_project: string, id: string) => {
        order.push(`workspace ${id}`);
      }),
    });
    await openTerminal("b");
    expect(order).toEqual(["pane b", "workspace w1"]);
  });

  it("gives way to where the user went meanwhile", async () => {
    const saveWorkspace = vi.fn(async (record) => record as never);
    useWorkspaceStore.setState({ activeWorkspaceId: "w2", saveWorkspace });
    let done = () => {};
    const busy = new Promise<void>((resolve) => (done = resolve));
    void changeLayout(() => busy);
    const opening = openTerminal("b");
    // Even the pane that is selected already.
    void activatePane("w2", "c");
    done();
    await opening;
    expect(saveWorkspace).not.toHaveBeenCalled();
    expect(useWorkspaceStore.getState().activeWorkspaceId).toBe("w2");
  });

  it("does not come back to a terminal that was closed meanwhile", async () => {
    const saveWorkspace = vi.fn(async (record) => record);
    useWorkspaceStore.setState({ saveWorkspace });
    useProjectStore.setState({
      selectWorkspace: vi.fn(async () => {
        useWorkspaceStore.setState((state) => ({
          workspaces: state.workspaces.map((workspace) =>
            workspace.id === "w1"
              ? { ...workspace, rootJson: JSON.stringify(leaf("a")) }
              : workspace,
          ),
        }));
      }),
    });
    await openTerminal("b");
    expect(saveWorkspace).toHaveBeenCalledOnce();
  });
});
