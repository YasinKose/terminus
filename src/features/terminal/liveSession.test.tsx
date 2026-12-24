import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PtyApi, PtyEventHandler, SessionLifecycle } from "@/lib/tauri/pty";
import { Terminal } from "@xterm/xterm";
import { useSessionMemory } from "@/features/sessions/sessionMemory";
import { findLiveSession, FRESH_MODES } from "./liveSession";
import { TerminalRuntimeRegistry } from "./runtime";
import { WEBGL_RELEASE_MS } from "./runtime/TerminalRuntime";
import { TerminalPane } from "./TerminalPane";
import { resetTerminalStoreForTests, useTerminalStore } from "./terminalStore";

function setup() {
  let emit: PtyEventHandler = () => undefined;
  let lifecycle: SessionLifecycle = "running";
  const openPty = vi.fn<PtyApi["openPty"]>(async (request, onEvent) => {
    emit = onEvent;
    return {
      sessionId: request.sessionId,
      lifecycle,
      cwd: "/start",
      cols: 80,
      rows: 24,
      foregroundProcessTitle: null,
    };
  });
  const ptyApi: PtyApi = {
    openPty,
    restartPty: openPty,
    writePty: async () => undefined,
    ackPty: async () => undefined,
    resizePty: async () => undefined,
    closePty: vi.fn(async () => undefined),
    listPtyStates: async () => [],
    validateCwd: async (path) => path,
  };
  const written: unknown[] = [];
  const attachWebgl = vi.fn(() => true);
  const detachWebgl = vi.fn();
  const focus = vi.fn();
  const registry = new TerminalRuntimeRegistry({
    createAdapter: () => ({
      open: () => undefined,
      write: (data, onParsed) => {
        written.push(data);
        onParsed?.();
      },
      focus,
      fit: () => undefined,
      dispose: () => undefined,
      attachWebgl,
      detachWebgl,
    }),
  });
  const show = () =>
    render(
      <TerminalPane
        sessionId="t1"
        projectId="p1"
        registry={registry}
        ptyApi={ptyApi}
      />,
    );
  return {
    openPty,
    ptyApi,
    registry,
    written,
    attachWebgl,
    detachWebgl,
    focus,
    show,
    startAs: (next: SessionLifecycle) => {
      lifecycle = next;
    },
    emit: (event: Parameters<PtyEventHandler>[0]) => act(() => emit(event)),
  };
}

const session = () => useTerminalStore.getState().sessions.t1;
const output = {
  event: "output",
  data: { sessionId: "t1", seq: 1, data: "x" },
} as const;

describe("a terminal without a panel", () => {
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    resetTerminalStoreForTests();
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it("is opened once, however often its panel comes and goes", async () => {
    const t = setup();
    const first = t.show();
    await waitFor(() => expect(session()?.status).toBe("running"));
    act(() => useTerminalStore.getState().setCwd("t1", "/moved"));
    first.unmount();
    t.show();
    await act(async () => vi.advanceTimersByTime(50));
    expect(t.openPty).toHaveBeenCalledTimes(1);
    expect(session()).toMatchObject({ status: "running", cwd: "/moved" });
  });

  it("stays exited when its program ends while hidden", async () => {
    const t = setup();
    const first = t.show();
    await waitFor(() => expect(session()?.status).toBe("running"));
    first.unmount();
    t.emit({ event: "exited", data: { sessionId: "t1", code: 3 } });
    t.show();
    await act(async () => vi.advanceTimersByTime(50));
    expect(session()).toMatchObject({ status: "exited", exitCode: 3 });
    expect(screen.getByRole("button", { name: /restart/i })).toBeVisible();
  });

  it("keeps reporting activity while hidden", async () => {
    const t = setup();
    const first = t.show();
    await waitFor(() => expect(session()?.status).toBe("running"));
    first.unmount();
    t.emit(output);
    await act(async () => vi.advanceTimersByTime(200));
    expect(session()).toMatchObject({ activity: "active", unread: true });
    await act(async () => vi.advanceTimersByTime(3000));
    expect(session()).toMatchObject({ activity: "quiet", unread: true });
  });

  it("shows that a shell it joins has already exited", async () => {
    const t = setup();
    t.startAs({ exited: { code: 0 } });
    t.show();
    await waitFor(() => expect(session()?.status).toBe("exited"));
  });

  it("tries again after a failed start", async () => {
    const t = setup();
    t.openPty.mockRejectedValueOnce(new Error("no shell"));
    const first = t.show();
    await waitFor(() => expect(session()?.status).toBe("error"));
    first.unmount();
    t.show();
    await waitFor(() => expect(session()?.status).toBe("running"));
  });

  it("closes a shell that starts after its terminal was closed", async () => {
    const t = setup();
    let finish = () => undefined as void;
    const opened = t.openPty.getMockImplementation()!;
    t.openPty.mockImplementationOnce(async (request, onEvent) => {
      await new Promise<void>((resolve) => {
        finish = resolve;
      });
      return opened(request, onEvent);
    });
    t.show().unmount();
    t.registry.delete("t1");
    finish();
    await waitFor(() => expect(t.ptyApi.closePty).toHaveBeenCalledWith("t1"));
  });

  it("gives up its graphics context only when it stays hidden", async () => {
    const t = setup();
    const first = t.show();
    await waitFor(() => expect(session()?.status).toBe("running"));
    expect(t.attachWebgl).toHaveBeenCalledTimes(1);
    first.unmount();
    const second = t.show();
    vi.advanceTimersByTime(WEBGL_RELEASE_MS + 50);
    expect(t.detachWebgl).not.toHaveBeenCalled();
    second.unmount();
    vi.advanceTimersByTime(WEBGL_RELEASE_MS + 50);
    expect(t.detachWebgl).toHaveBeenCalledTimes(1);
    t.show();
    expect(t.attachWebgl).toHaveBeenCalledTimes(2);
  });

  it("stays exited when that is known before the start is answered", async () => {
    const t = setup();
    const opened = t.openPty.getMockImplementation()!;
    let answer = () => undefined as void;
    t.openPty.mockImplementationOnce(async (request, onEvent) => {
      const state = await opened(request, onEvent);
      await new Promise<void>((resolve) => {
        answer = resolve;
      });
      return state;
    });
    t.show();
    await waitFor(() => expect(t.openPty).toHaveBeenCalled());
    t.emit({ event: "started", data: { sessionId: "t1", cwd: "/w" } });
    t.emit({ event: "exited", data: { sessionId: "t1", code: 1 } });
    await act(async () => answer());
    expect(session()).toMatchObject({ status: "exited", exitCode: 1 });
  });

  it("knows the folder of a shell that took the place of the first one", async () => {
    const t = setup();
    const started = (cwd: string) =>
      t.emit({ event: "started", data: { sessionId: "t1", cwd } });
    const opened = t.openPty.getMockImplementation()!;
    let first = 0;
    t.openPty.mockImplementationOnce(async (request, onEvent) => {
      const state = await opened(request, onEvent);
      first = findLiveSession(t.registry.get("t1"))!.shell();
      onEvent({ event: "started", data: { sessionId: "t1", cwd: "/start" } });
      return state;
    });
    t.show();
    await waitFor(() => expect(session()?.status).toBe("running"));
    expect(session()?.cwd).toBe("/start");
    const live = findLiveSession(t.registry.get("t1"))!;
    expect(live.shell()).toBe(first);
    t.written.length = 0;
    started("/other");
    expect(live.shell()).toBe(first + 1);
    expect(live.launches()).toBe(1);
    expect(session()?.cwd).toBe("/other");
    expect(t.written).toEqual([FRESH_MODES]);
  });

  it("notices another shell in a terminal that ran before the page", async () => {
    const t = setup();
    t.show();
    await waitFor(() => expect(session()?.status).toBe("running"));
    const live = findLiveSession(t.registry.get("t1"))!;
    const before = live.shell();
    t.emit({ event: "started", data: { sessionId: "t1", cwd: "/start" } });
    expect(live.shell()).toBe(before + 1);
  });

  it("gives the next shell a terminal as a new one is", async () => {
    const term = new Terminal({ cols: 20, rows: 5, allowProposedApi: true });
    const write = (data: string) =>
      new Promise<void>((resolve) => term.write(data, resolve));
    const state = () => ({
      modes: { ...term.modes },
      screen: term.buffer.active.type,
      cursor: [term.buffer.active.cursorX, term.buffer.active.cursorY],
      line: term.buffer.active.getLine(0)?.translateToString(true),
    });
    await write("one\r\n$ ");
    const before = state();
    await write(FRESH_MODES);
    expect(state()).toEqual(before);
    // An editor that was killed.
    await write("\u001b[?1049h\u001b[?1h\u001b[?2004h\u001b[?1003h\u001b[?1006h");
    await write("\u001b[4;9Hx");
    expect(state()).not.toEqual(before);
    await write(FRESH_MODES);
    expect(state()).toEqual(before);
    term.dispose();
  });

  it("hears nothing more once another has its place", async () => {
    const t = setup();
    const opened = t.openPty.getMockImplementation()!;
    let old: PtyEventHandler = () => undefined;
    t.openPty.mockImplementationOnce(async (request, onEvent) => {
      old = onEvent;
      return opened(request, onEvent);
    });
    const first = t.show();
    await waitFor(() => expect(session()?.status).toBe("running"));
    act(() => old(output));
    first.unmount();
    t.registry.delete("t1");
    act(() => useTerminalStore.getState().removeSession("t1"));
    t.show();
    await waitFor(() => expect(session()?.status).toBe("running"));
    act(() => old({ event: "exited", data: { sessionId: "t1", code: 0 } }));
    await act(async () => vi.advanceTimersByTime(3000));
    expect(session()).toMatchObject({ status: "running", unread: false });
  });

  it("shows a card for a stopped one, and starts it where it was", async () => {
    const t = setup();
    useSessionMemory.setState({
      entries: { t1: { stopped: true, cwd: "/shop/api", title: "Logs" } },
    });
    t.show();
    expect(screen.getByRole("status")).toHaveTextContent("Stopped");
    expect(screen.getByText("/shop/api")).toBeVisible();
    await act(async () => vi.advanceTimersByTime(50));
    expect(t.openPty).not.toHaveBeenCalled();
    expect(t.registry.has("t1")).toBe(false);

    act(() => screen.getByRole("button", { name: "Start terminal" }).click());
    await waitFor(() => expect(session()?.status).toBe("running"));
    expect(t.openPty).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ sessionId: "t1", initialCwd: "/shop/api" }),
      expect.anything(),
    );
    expect(screen.queryByRole("button", { name: "Start terminal" })).toBeNull();
    useSessionMemory.setState({ entries: {} });
  });

  it("cannot be started again before its programs have ended", async () => {
    const t = setup();
    t.show();
    await waitFor(() => expect(session()?.status).toBe("running"));
    act(() => {
      useSessionMemory.setState({ entries: { t1: { stopped: true } } });
    });
    // Its shell runs until it is noted that it was stopped.
    expect(screen.queryByRole("status")).toBeNull();
    act(() => useTerminalStore.getState().markClosing("t1"));
    expect(screen.getByRole("status")).toHaveTextContent("Stopping…");
    const button = () => screen.getByRole("button", { name: "Start terminal" });
    expect(button()).toBeDisabled();
    act(() => {
      t.registry.delete("t1");
      useTerminalStore.getState().removeSession("t1");
    });
    expect(button()).toBeEnabled();
    useSessionMemory.setState({ entries: {} });
  });

  it("hears nothing more from the shell before a restart", async () => {
    const t = setup();
    const opened = t.openPty.getMockImplementation()!;
    let old: PtyEventHandler = () => undefined;
    t.openPty.mockImplementationOnce(async (request, onEvent) => {
      old = onEvent;
      return opened(request, onEvent);
    });
    t.show();
    await waitFor(() => expect(session()?.status).toBe("running"));
    const live = findLiveSession(t.registry.get("t1"))!;
    const before = live.launches();
    await act(() => live.restart({ projectId: "p1" }));
    expect(live.launches()).toBe(before + 1);
    act(() => old({ event: "exited", data: { sessionId: "t1", code: 0 } }));
    expect(session()?.status).toBe("running");
  });

  it("ends a shell that only starts while its terminal is being closed", async () => {
    const t = setup();
    const opened = t.openPty.getMockImplementation()!;
    let answer = () => undefined as void;
    t.openPty.mockImplementationOnce(async (request, onEvent) => {
      await new Promise<void>((resolve) => {
        answer = resolve;
      });
      const state = await opened(request, onEvent);
      onEvent({ event: "started", data: { sessionId: "t1", cwd: "/w" } });
      return state;
    });
    t.show();
    await waitFor(() => expect(t.openPty).toHaveBeenCalled());
    useTerminalStore.getState().markClosing("t1");
    await act(async () => answer());
    expect(t.ptyApi.closePty).toHaveBeenCalledExactlyOnceWith("t1");
    expect(session()?.status).toBe("closing");
  });

  it("starts no shell in a terminal that is being closed", async () => {
    const t = setup();
    useTerminalStore.getState().ensureSession("t1", "p1");
    useTerminalStore.getState().markClosing("t1");
    t.show();
    await act(async () => vi.advanceTimersByTime(50));
    expect(t.openPty).not.toHaveBeenCalled();
    expect(session()?.status).toBe("closing");
  });

  it("takes no keys while it is hidden", async () => {
    const t = setup();
    const first = t.show();
    await waitFor(() => expect(session()?.status).toBe("running"));
    const runtime = t.registry.get("t1")!;
    t.focus.mockClear();
    first.unmount();
    runtime.focus();
    expect(t.focus).not.toHaveBeenCalled();
    expect(
      document.querySelector("[data-terminus-parking]")?.hasAttribute("inert"),
    ).toBe(true);
    t.show();
    runtime.focus();
    expect(t.focus).toHaveBeenCalled();
  });

  it("does not take a redraw after a new size for news", async () => {
    const t = setup();
    t.show();
    await waitFor(() => expect(session()?.status).toBe("running"));
    await vi.advanceTimersByTimeAsync(5000);
    findLiveSession(t.registry.get("t1"))?.resize({ cols: 50, rows: 20 });
    t.emit(output);
    await vi.advanceTimersByTimeAsync(600);
    expect(session()).toMatchObject({ activity: "quiet", unread: false });
    t.emit(output);
    await vi.advanceTimersByTimeAsync(300);
    expect(session()?.unread).toBe(true);
  });
});
