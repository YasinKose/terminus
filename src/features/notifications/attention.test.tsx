import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OverlayMark, useOverlays } from "@/components/ui/overlay-mark";
import {
  resetEditorForTests,
  useEditorStore,
} from "@/features/editor/editorStore";
import {
  recentTerminals,
  resetRecentTerminalsForTests,
} from "@/features/navigation/recentTerminals";
import { useProjectStore } from "@/features/projects/projectStore";
import { useSettingsStore } from "@/features/settings/settingsStore";
import { useTerminalStore } from "@/features/terminal/terminalStore";
import { useUiStore } from "@/features/ui/uiStore";
import { activatePane, changeLayout } from "@/features/workspaces/layout";
import { useWorkspaceStore } from "@/features/workspaces/workspaceStore";
import {
  forgetTerminal,
  markPaneSeen,
  reportProgramStatus,
  observeProgram,
  resetAttentionForTests,
  SEEN_AFTER_MS,
  setNotificationsApi,
  signalAttention,
  signalBell,
  signalCall,
  SNOOZE_MS,
  snoozeTerminal,
  useAttentionStore,
  wakeTerminal,
} from "./attention";
import { NotificationHost } from "./NotificationHost";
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
  resetEditorForTests();
  useUiStore.setState({ focusedPanes: {}, jira: null });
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
      "a pane behind the editor",
      () => useEditorStore.setState({ isOpen: true, covers: true }),
      "a",
    ],
    [
      "a pane behind Jira",
      () => useUiStore.setState({ jira: {} }),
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

  it("stays quiet about the selected pane beside the editor", () => {
    useEditorStore.setState({ isOpen: true, covers: false });
    signalAttention("a", "finished");
    // It says nothing any more once it is closed.
    useEditorStore.setState({ isOpen: false, covers: true });
    signalAttention("a", "blocked");
    expect(notify).not.toHaveBeenCalled();
    expect(waiting()).toEqual({});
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

describe("a call of Claude", () => {
  const text = "Build failed: 2 auth tests";

  it("comes with its own words and says from where", () => {
    signalCall("b", { text, at: Date.now() });
    expect(notify.mock.calls).toEqual([
      [{ sessionId: "b", reason: "message", title: "Shop · Main · Server", body: text }],
    ]);
    expect(waiting()).toEqual({ b: "notice" });
  });

  it("comes as well when it follows another", () => {
    signalCall("b", { text, at: Date.now() });
    signalCall("b", { text: "Fixed", at: Date.now() + 1 });
    expect(notify).toHaveBeenCalledTimes(2);
  });

  it("follows when the user wants notifications", () => {
    signalCall("a", { text, at: Date.now() });
    useSettingsStore.setState({ notificationMode: "off" });
    signalCall("b", { text, at: Date.now() });
    expect(notify).not.toHaveBeenCalled();
    expect(waiting()).toEqual({ b: "notice" });
  });

  it("does not come twice when Claude also writes it to the terminal", () => {
    const at = Date.now();
    signalAttention("b", "notice");
    vi.advanceTimersByTime(5000);
    signalCall("b", { text, at });
    expect(notify).toHaveBeenCalledTimes(1);
    signalCall("b", { text, at: Date.now() });
    expect(notify).toHaveBeenCalledTimes(2);
  });

  it("comes while a question there is put off, which stays so", () => {
    report("b", "state=blocked");
    snoozeTerminal("b");
    notify.mockClear();
    signalCall("b", { text, at: Date.now() });
    expect(notify).toHaveBeenCalledTimes(1);
    expect(waiting()).toEqual({});
    expect(useAttentionStore.getState().snoozed.b?.reason).toBe("blocked");
  });

  it("is over once the terminal is closed", () => {
    signalCall("gone", { text, at: Date.now() });
    expect(notify).not.toHaveBeenCalled();
    expect(waiting()).toEqual({});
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

describe("putting a terminal off", () => {
  const question = (text: string) => `state=blocked:msg=${btoa(text)}`;
  const since = () => useAttentionStore.getState().since.b;

  it("ends after a while, with a reminder", () => {
    vi.setSystemTime(1000);
    report("b", question("Restart?"));
    vi.setSystemTime(5000);
    snoozeTerminal("b");
    expect(waiting()).toEqual({});
    expect(useAttentionStore.getState().snoozed.b).toEqual({
      reason: "blocked",
      since: 1000,
      until: 5000 + SNOOZE_MS,
    });
    // The same question again, and what agents send along with it.
    report("b", question("Restart?"));
    signalBell("b");
    signalAttention("b", "notice");
    expect(waiting()).toEqual({});
    expect(notify).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(SNOOZE_MS);
    expect(waiting()).toEqual({ b: "blocked" });
    expect(since()).toBe(1000);
    expect(useAttentionStore.getState().snoozed).toEqual({});
    expect(notify).toHaveBeenCalledTimes(2);
  });

  it("ends with a new question, and with the answer", () => {
    report("b", question("Restart?"));
    snoozeTerminal("b");
    report("b", question("Delete it?"));
    expect(waiting()).toEqual({ b: "blocked" });
    snoozeTerminal("b");
    report("b", "state=working");
    expect(waiting()).toEqual({});
    expect(useAttentionStore.getState().snoozed).toEqual({});
    vi.advanceTimersByTime(SNOOZE_MS);
    expect(waiting()).toEqual({});
  });

  it("ends for a call when there is a new one", () => {
    signalAttention("b", "notice");
    snoozeTerminal("b");
    signalAttention("b", "notice");
    expect(waiting()).toEqual({ b: "notice" });
  });

  it("keeps a call, whatever the program does meanwhile", () => {
    report("b", "state=working");
    signalAttention("b", "notice");
    snoozeTerminal("b");
    report("b", "state=idle");
    observeProgram("b", null);
    expect(useAttentionStore.getState().snoozed.b?.reason).toBe("notice");
    vi.advanceTimersByTime(SNOOZE_MS);
    expect(waiting()).toEqual({ b: "notice" });
  });

  it("does not bring back a question that was answered", () => {
    report("b", "state=done:id=one");
    report("b", "state=blocked:id=two");
    snoozeTerminal("b");
    report("b", "state=clear:id=two");
    expect(waiting()).toEqual({ b: "finished" });
    snoozeTerminal("b");
    vi.advanceTimersByTime(SNOOZE_MS);
    expect(waiting()).toEqual({ b: "finished" });
    expect(notify).not.toHaveBeenLastCalledWith(
      expect.objectContaining({ reason: "blocked" }),
    );
  });

  it("comes back with the question that is still open", () => {
    vi.setSystemTime(1000);
    report("b", "state=blocked:id=one");
    vi.setSystemTime(2000);
    report("b", "state=blocked:id=two");
    snoozeTerminal("b");
    report("b", "state=clear:id=two");
    expect(waiting()).toEqual({});
    vi.advanceTimersByTime(SNOOZE_MS);
    expect(waiting()).toEqual({ b: "blocked" });
    expect(since()).toBe(1000);
  });

  it("ends for the next question of a program that is only observed", () => {
    observeProgram("b", "blocked", 1);
    snoozeTerminal("b");
    observeProgram("b", "blocked", 1);
    expect(waiting()).toEqual({});
    observeProgram("b", "blocked", 2);
    expect(waiting()).toEqual({ b: "blocked" });
    expect(since()).toBe(2);
  });

  it("ends on time after the computer slept", () => {
    report("b", "state=blocked");
    snoozeTerminal("b");
    // Its timers stood still.
    vi.setSystemTime(Date.now() + SNOOZE_MS);
    vi.advanceTimersByTime(60_000);
    expect(waiting()).toEqual({ b: "blocked" });
    expect(notify).toHaveBeenCalledTimes(2);
    vi.advanceTimersByTime(SNOOZE_MS);
    expect(notify).toHaveBeenCalledTimes(2);
  });

  it("ends when the user looks at a result that was put off", () => {
    useAttentionStore.setState({ windowActive: false });
    render(<NotificationHost />);
    act(() => report("a", "state=done"));
    act(() => snoozeTerminal("a"));
    act(() => useAttentionStore.setState({ windowActive: true }));
    act(() => vi.advanceTimersByTime(SEEN_AFTER_MS));
    expect(useAttentionStore.getState().snoozed).toEqual({});
    act(() => vi.advanceTimersByTime(SNOOZE_MS));
    expect(waiting()).toEqual({});
  });

  it("ends for a call from what runs after the agent", () => {
    const run = (foregroundProcessTitle: string | null) =>
      useTerminalStore.setState({
        sessions: { b: { foregroundProcessTitle } as never },
      });
    run("Claude Code");
    report("b", "state=done");
    snoozeTerminal("b");
    // The agent says once more that it is done.
    signalAttention("b", "notice");
    expect(waiting()).toEqual({});
    run(null);
    signalAttention("b", "notice");
    expect(waiting()).toEqual({ b: "notice" });
    useTerminalStore.setState({ sessions: {} });
  });

  it("can be taken back, and goes with the terminal", () => {
    snoozeTerminal("b");
    expect(useAttentionStore.getState().snoozed).toEqual({});
    report("b", "state=error");
    snoozeTerminal("b");
    wakeTerminal("b");
    expect(waiting()).toEqual({ b: "failed" });
    snoozeTerminal("b");
    forgetTerminal("b");
    vi.advanceTimersByTime(SNOOZE_MS);
    expect(waiting()).toEqual({});
  });
});

describe("a program that is only observed", () => {
  it("asks for the user like one that reports", () => {
    observeProgram("b", "working", 0);
    expect(waiting()).toEqual({});
    observeProgram("b", "idle", 10);
    expect(waiting()).toEqual({ b: "finished" });
    expect(useAttentionStore.getState().since).toEqual({ b: 10 });
    expect(notify).toHaveBeenCalledTimes(1);
    observeProgram("b", null);
    expect(waiting()).toEqual({});
    expect(useAttentionStore.getState().programs).toEqual({});
  });

  it("is no news when the user saw it end and then went on", () => {
    const go = (activePaneId: string) =>
      act(() =>
        useWorkspaceStore.setState(({ workspaces }) => ({
          workspaces: workspaces.map((workspace) =>
            workspace.id === "w1" ? { ...workspace, activePaneId } : workspace,
          ),
        })),
      );
    vi.setSystemTime(100_000);
    render(<NotificationHost />);
    act(() => observeProgram("a", "working", 90_000));
    vi.setSystemTime(104_000);
    go("b");
    // Passing through once more does not take that back.
    vi.setSystemTime(104_500);
    go("a");
    vi.setSystemTime(104_700);
    go("b");
    act(() => observeProgram("a", "idle", 102_000));
    expect(waiting()).toEqual({});
    expect(notify).not.toHaveBeenCalled();
    expect(useAttentionStore.getState().programs.a?.state).toBe("finished");

    act(() => observeProgram("a", "working", 106_000));
    // The user only passes through, some time after it ended.
    vi.setSystemTime(109_800);
    go("a");
    vi.setSystemTime(110_000);
    go("b");
    act(() => observeProgram("a", "idle", 107_000));
    expect(waiting()).toEqual({ a: "finished" });
    expect(notify).toHaveBeenCalledTimes(1);
  });

  it("is ignored when its terminal is gone", () => {
    observeProgram("gone", "working");
    expect(useAttentionStore.getState().programs).toEqual({});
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

  it("does not happen behind Jira, and begins anew when that closes", () => {
    render(<NotificationHost />);
    act(() => useUiStore.setState({ jira: {} }));
    act(() => signalAttention("a", "finished"));
    act(() => vi.advanceTimersByTime(SEEN_AFTER_MS * 2));
    expect(waiting()).toEqual({ a: "finished" });
    act(() => useUiStore.setState({ jira: null }));
    act(() => vi.advanceTimersByTime(SEEN_AFTER_MS - 1));
    expect(waiting()).toEqual({ a: "finished" });
    act(() => vi.advanceTimersByTime(1));
    expect(waiting()).toEqual({});
  });

  it("does not happen while the user goes through the terminals", () => {
    act(() => useOverlays.setState({ isNavigating: true }));
    render(<NotificationHost />);
    act(() => signalAttention("a", "finished"));
    act(() => vi.advanceTimersByTime(SEEN_AFTER_MS * 2));
    expect(waiting()).toEqual({ a: "finished" });
    act(() => useOverlays.setState({ isNavigating: false }));
    act(() => vi.advanceTimersByTime(SEEN_AFTER_MS));
    expect(waiting()).toEqual({});
  });

  it("makes it the one used last", () => {
    resetRecentTerminalsForTests();
    render(<NotificationHost />);
    act(() => vi.advanceTimersByTime(SEEN_AFTER_MS - 1));
    expect(recentTerminals()).toEqual([]);
    act(() => vi.advanceTimersByTime(1));
    expect(recentTerminals()).toEqual(["a"]);
  });

  it("leaves visible but unselected panes marked", () => {
    render(<NotificationHost />);
    act(() => signalAttention("b", "finished"));
    act(() => vi.advanceTimersByTime(SEEN_AFTER_MS * 5));
    expect(waiting()).toEqual({ b: "finished" });
  });

  it("forgets the result of a program that has ended", () => {
    report("b", "state=error");
    reportProgramStatus("b", { type: "prompt" });
    expect(useAttentionStore.getState().programs.b?.state).toBe("failed");
    markPaneSeen("b");
    expect(useAttentionStore.getState().programs).toEqual({});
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

  it.each([
    [true, "hides an editor that covers it"],
    [false, "leaves an editor beside it open"],
  ])("covers: %s, %s", async (covers) => {
    const selectWorkspace = vi.fn(async () => undefined);
    useProjectStore.setState({ selectWorkspace });
    useWorkspaceStore.setState({
      saveWorkspace: vi.fn(async (record: unknown) => record as never),
    });
    useEditorStore.setState({ isOpen: true, covers });
    useUiStore.setState({ jira: {} });
    await openTerminal("b");
    expect(selectWorkspace).toHaveBeenCalledOnce();
    expect(useEditorStore.getState().isOpen).toBe(!covers);
    expect(useUiStore.getState().jira).toBeNull();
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
