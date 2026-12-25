import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { toast } from "sonner";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  resetSessionMemoryForTests,
  setSessionMemoryApi,
  useSessionMemory,
} from "@/features/sessions/sessionMemory";
import {
  resetAttentionForTests,
  setNotificationsApi,
  useAttentionStore,
} from "@/features/notifications/attention";
import { createTerminalLeaf } from "@/features/panes/model";
import * as actions from "@/features/sessions/sessionActions";
import * as live from "@/features/terminal/liveSession";
import { whileStopping } from "@/features/terminal/stopped";
import {
  resetTerminalStoreForTests,
  useTerminalStore,
} from "@/features/terminal/terminalStore";
import { useWorkspaceStore } from "@/features/workspaces/workspaceStore";
import type { ClaudeApi, ClaudeNow, ClaudeResume } from "@/lib/tauri/claude";
import type { TerminalNotification } from "@/lib/tauri/notifications";
import { fakeClaudeApi } from "@/test/claudeApi";
import { ClaudeSessionHost, TRACK_INTERVAL_MS } from "./ClaudeSessionHost";
import {
  forgetResume,
  freezeSessions,
  LAST_LOOK_MS,
  lookOnceMore,
  SAVING_MS,
  resetClaudeResumeForTests,
  setClaudeApi,
  resumeClaude,
  SLOW_LOOK_MS,
  START_TIMEOUT_MS,
  trackClaude,
  useClaudeResume,
} from "./resume";
import { ResumeBar } from "./ResumeBar";

const A = "0b9d6a52-6c1e-4a53-9d0a-0f0c6f4f1a01";
const B = "0b9d6a52-6c1e-4a53-9d0a-0f0c6f4f1a02";
const resume = vi.fn<ClaudeApi["resume"]>();
const sessionOf = vi.fn<ClaudeApi["sessionOf"]>();
const now = (id: string, more: Partial<ClaudeNow> = {}): ClaudeNow => ({
  id,
  state: null,
  since: null,
  calls: [],
  ...more,
});
let launches = 1;
const memory = () => useSessionMemory.getState().entries.t1;
const terminal = () => useTerminalStore.getState();
const session = () => terminal().sessions.t1;
const settle = (ms = 0) => act(() => vi.advanceTimersByTimeAsync(ms));

function show(entry: Parameters<
  ReturnType<typeof useSessionMemory.getState>["remember"]
>[1]) {
  useSessionMemory.getState().remember("t1", entry);
  render(
    <>
      <ClaudeSessionHost />
      <ResumeBar sessionId="t1" />
    </>,
  );
}
const continueButton = () =>
  screen.queryByRole("button", { name: "Continue where it left off" });

beforeEach(() => {
  vi.useFakeTimers();
  resetTerminalStoreForTests();
  resetSessionMemoryForTests();
  resetClaudeResumeForTests();
  resetAttentionForTests();
  setSessionMemoryApi({ saveSetting: async () => undefined });
  setClaudeApi(fakeClaudeApi({ resume, sessionOf }));
  resume.mockReset().mockResolvedValue("started");
  sessionOf.mockReset().mockResolvedValue(now(A));
  launches = 1;
  vi.spyOn(live, "findLiveSession").mockReturnValue({
    launches: () => launches,
    shell: () => launches,
  } as Partial<live.LiveSession> as live.LiveSession);
  terminal().ensureSession("t1", "p1");
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

const openTerminals = (id: string) =>
  useWorkspaceStore.setState({
    workspaces: [
      {
        id: "w1",
        projectId: "p1",
        name: "Main",
        rootJson: JSON.stringify(createTerminalLeaf(id)),
        activePaneId: null,
        position: 0,
        createdAt: 0,
        updatedAt: 0,
        initialized: true,
      },
    ],
  });

describe("after a restart", () => {
  it("offers the session and types only when asked", async () => {
    show({ claude: A, claudeTitle: "Refund flow" });
    expect(continueButton()).toBeNull();
    act(() => terminal().markRunning("t1"));
    await settle(TRACK_INTERVAL_MS);
    expect(screen.getByText("Refund flow")).toBeVisible();
    expect(resume).not.toHaveBeenCalled();

    fireEvent.click(continueButton()!);
    await settle();
    expect(resume).toHaveBeenCalledExactlyOnceWith("t1", A, false, false);
    expect(continueButton()).toBeNull();
  });

  it("offers it again when Claude does not appear", async () => {
    show({ claude: A });
    act(() => terminal().markRunning("t1"));
    fireEvent.click(continueButton()!);
    await settle(START_TIMEOUT_MS);
    expect(continueButton()).toBeVisible();
  });

  it.each<[ClaudeResume, RegExp, boolean]>([
    ["running", /open in another terminal/, true],
    ["busy", /not ready/, true],
    ["unfinished", /Press Enter or Ctrl\+C/, true],
    ["missing", /no longer has/, false],
    ["wrongShell", /Command Prompt, PowerShell and WSL only/, false],
    ["noClaude", /was not found/, true],
    ["noAnswer", /Linux.*does not answer/, true],
  ])("explains %s", async (result, text, canRetry) => {
    resume.mockResolvedValue(result);
    show({ claude: A });
    act(() => terminal().markRunning("t1"));
    fireEvent.click(continueButton()!);
    await settle();
    expect(screen.getByRole("status")).toHaveTextContent(text);
    expect(continueButton() !== null).toBe(canRetry);
  });

  it("starts a used shell again only after a second press", async () => {
    resume.mockResolvedValueOnce("used");
    show({ claude: A });
    act(() => terminal().markRunning("t1"));
    fireEvent.click(continueButton()!);
    await settle();
    expect(screen.getByRole("status")).toHaveTextContent(/typed.*is lost/);
    expect(continueButton()).toBeNull();
    fireEvent.click(
      screen.getByRole("button", { name: "Start again and continue" }),
    );
    await settle();
    expect(resume.mock.calls).toEqual([
      ["t1", A, false, false],
      ["t1", A, false, true],
    ]);
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("ignores an answer about the shell before a restart", async () => {
    let answer: (result: ClaudeResume) => void = () => undefined;
    resume.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
    show({ claude: A });
    act(() => terminal().markRunning("t1"));
    fireEvent.click(continueButton()!);
    await settle();
    expect(continueButton()).toBeNull();
    launches += 1;
    act(() => terminal().markStarting("t1"));
    act(() => terminal().markRunning("t1"));
    expect(continueButton()).toBeVisible();
    answer("busy");
    await settle();
    expect(screen.getByRole("status")).not.toHaveTextContent(/not ready/);
  });

  it("does not type into a shell that was started after the click", async () => {
    let selected = () => {};
    vi.spyOn(actions, "showSession").mockReturnValue(
      new Promise((resolve) => (selected = resolve)),
    );
    show({ claude: A });
    act(() => terminal().markRunning("t1"));
    fireEvent.click(continueButton()!);
    launches += 1;
    act(() => terminal().markStarting("t1"));
    act(() => terminal().markRunning("t1"));
    selected();
    await settle();
    expect(resume).not.toHaveBeenCalled();
    expect(continueButton()).toBeVisible();
  });

  it("keeps no answer about a terminal that was closed", async () => {
    let answer: (result: ClaudeResume) => void = () => undefined;
    resume.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
    show({ claude: A });
    act(() => terminal().markRunning("t1"));
    fireEvent.click(continueButton()!);
    await settle();
    vi.mocked(live.findLiveSession).mockReturnValue(null);
    forgetResume("t1");
    answer("missing");
    await settle();
    expect(useClaudeResume.getState().tries).toEqual({});
  });

  it("forgets a session the user dismisses", () => {
    show({ claude: A, claudeTitle: "x", title: "Kept" });
    act(() => terminal().markRunning("t1"));
    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(memory()).toEqual({ title: "Kept" });
    expect(continueButton()).toBeNull();
  });
});

describe("an imported session", () => {
  it("goes on by itself, once", async () => {
    show({ claude: A, autoResume: true });
    act(() => terminal().markRunning("t1"));
    await settle();
    expect(resume).toHaveBeenCalledOnce();
    expect(memory()).toEqual({ claude: A });
    act(() => terminal().markStarting("t1"));
    act(() => terminal().markRunning("t1"));
    await settle();
    expect(resume).toHaveBeenCalledOnce();
  });
});

describe("a stopped terminal that runs again", () => {
  const stopped = { claude: A, stopped: true, cwd: "/shop/api" };

  it("goes on with its session, and is not stopped any more", async () => {
    const saveSetting = vi.fn(async () => undefined);
    setSessionMemoryApi({ saveSetting });
    show(stopped);
    act(() => terminal().markRunning("t1"));
    await settle();
    expect(resume).toHaveBeenCalledExactlyOnceWith("t1", A, true, false);
    expect(memory()).toEqual({ claude: A });
    expect(saveSetting).toHaveBeenCalledBefore(resume);
  });

  it("says why it could not go on, as the user asked for it", async () => {
    resume.mockResolvedValue("busy");
    show(stopped);
    act(() => terminal().markRunning("t1"));
    await settle();
    expect(screen.getByRole("status")).toHaveTextContent(/not ready/);
    expect(continueButton()).toBeVisible();
  });

  it("waits for its old Claude, which can still be saving", async () => {
    resume.mockResolvedValue("running");
    show(stopped);
    act(() => terminal().markRunning("t1"));
    await settle(1000);
    expect(screen.queryByRole("status")).toBeNull();
    resume.mockResolvedValue("started");
    await settle(1000);
    const calls = resume.mock.calls.length;
    await settle(1000);
    expect(resume).toHaveBeenCalledTimes(calls);
    expect(useClaudeResume.getState().tries.t1).toBe("started");
  });

  it("says that its session is open elsewhere, but not at once", async () => {
    resume.mockResolvedValue("running");
    show(stopped);
    act(() => terminal().markRunning("t1"));
    await settle(SAVING_MS + 500);
    expect(useClaudeResume.getState().tries.t1).toBe("running");
    const calls = resume.mock.calls.length;
    await settle(1000);
    expect(resume).toHaveBeenCalledTimes(calls);
  });

  it("keeps its session when Claude has gone before the answer came", async () => {
    let answer: (result: ClaudeResume) => void = () => undefined;
    resume.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    sessionOf.mockResolvedValue(null);
    show(stopped);
    act(() => terminal().markRunning("t1"));
    await settle();
    act(() => terminal().setForegroundProcessTitle("t1", "Claude Code"));
    act(() => terminal().setForegroundProcessTitle("t1", null));
    answer("started");
    await settle();
    expect(memory()?.claude).toBe(A);
    expect(continueButton()).toBeVisible();
  });

  it("only gets a shell when there was no Claude", async () => {
    const saveSetting = vi.fn(async () => undefined);
    setSessionMemoryApi({ saveSetting });
    show({ title: "Logs", stopped: true, cwd: "/shop" });
    act(() => terminal().markRunning("t1"));
    await settle();
    expect(resume).not.toHaveBeenCalled();
    expect(memory()).toEqual({ title: "Logs" });
    // Else a crash would find it stopped.
    expect(saveSetting).toHaveBeenLastCalledWith("sessionMemory", {
      t1: { title: "Logs" },
    });
  });

  it("tells when its folder is gone", async () => {
    const warning = vi.spyOn(toast, "warning");
    show(stopped);
    act(() => terminal().markRunning("t1", "/shop"));
    await settle();
    expect(warning).toHaveBeenCalledExactlyOnceWith(
      expect.stringContaining("/shop/api"),
    );
  });

  it("keeps its session when Claude ends before it has shown it", async () => {
    sessionOf.mockResolvedValue(null);
    show(stopped);
    act(() => terminal().markRunning("t1"));
    await settle();
    act(() => terminal().setForegroundProcessTitle("t1", "Claude Code"));
    await settle();
    act(() => terminal().setForegroundProcessTitle("t1", null));
    await settle();
    expect(memory()?.claude).toBe(A);
    expect(continueButton()).toBeVisible();
  });

  it("stays stopped while no shell could be started", async () => {
    show(stopped);
    act(() =>
      terminal().markError("t1", { code: "x", message: "x", recoverable: true }),
    );
    expect(memory()).toEqual(stopped);
  });
});

describe("an imported session that cannot go on by itself", () => {
  it.each<ClaudeResume>(["busy", "unfinished", "used"])(
    "is offered without a complaint when the shell is %s",
    async (result) => {
      resume.mockResolvedValue(result);
      show({ claude: A, claudeTitle: "Refund flow", autoResume: true });
      act(() => terminal().markRunning("t1"));
      await settle();
      expect(resume).toHaveBeenCalledExactlyOnceWith("t1", A, true, false);
      expect(screen.getByText("Refund flow")).toBeVisible();
      expect(continueButton()).toBeVisible();
    },
  );

  it("does not promise it again after a crash", async () => {
    const saveSetting = vi.fn(async () => undefined);
    setSessionMemoryApi({ saveSetting });
    show({ claude: A, autoResume: true });
    act(() => terminal().markRunning("t1"));
    await settle();
    expect(saveSetting).toHaveBeenCalledWith("sessionMemory", {
      t1: { claude: A },
    });
    expect(saveSetting).toHaveBeenCalledBefore(resume);
  });
});

it("only offers it when the promise could not be taken back", async () => {
  setSessionMemoryApi({
    saveSetting: async () => {
      throw new Error("disk full");
    },
  });
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  show({ claude: A, autoResume: true });
  act(() => terminal().markRunning("t1"));
  await settle();
  expect(resume).not.toHaveBeenCalled();
  expect(continueButton()).toBeVisible();
});

describe("while Claude runs", () => {
  it("follows the session and forgets it at the prompt", async () => {
    show({});
    act(() => {
      terminal().markRunning("t1");
      terminal().setTitle("t1", "✳ Refund flow");
      terminal().setForegroundProcessTitle("t1", "Claude Code");
    });
    await settle();
    expect(memory()).toMatchObject({ claude: A, claudeTitle: "Refund flow" });

    sessionOf.mockResolvedValue(now(B));
    await settle(TRACK_INTERVAL_MS);
    expect(memory()?.claude).toBe(B);

    act(() => terminal().setForegroundProcessTitle("t1", null));
    expect(memory()?.claude).toBeUndefined();
    expect(memory()?.title).toBeUndefined();
    expect(terminal().sessions.t1?.title).toBe("Terminal");
  });

  it("shows what it does when it does not report to the terminal", async () => {
    const program = () => useAttentionStore.getState().programs.t1;
    openTerminals("t1");
    sessionOf.mockResolvedValue(now(A, { state: "working", since: 5 }));
    show({});
    act(() => {
      terminal().markRunning("t1");
      terminal().setForegroundProcessTitle("t1", "Claude Code");
    });
    await settle();
    expect(program()).toEqual({ state: "working", message: null, since: 5 });
    act(() => terminal().setForegroundProcessTitle("t1", null));
    expect(program()).toBeUndefined();
  });

  it("does not take another session for the end of a turn", async () => {
    const waiting = () => useAttentionStore.getState().waiting.t1;
    openTerminals("t1");
    sessionOf.mockResolvedValue(now(A, { state: "idle", since: 100 }));
    show({});
    act(() => {
      terminal().markRunning("t1");
      terminal().setForegroundProcessTitle("t1", "Claude Code");
    });
    await settle();
    // The user goes to it with /resume.
    sessionOf.mockResolvedValue(now(B, { state: "idle", since: 50 }));
    await settle(TRACK_INTERVAL_MS);
    expect(memory()?.claude).toBe(B);
    expect(waiting()).toBeUndefined();
    sessionOf.mockResolvedValue(now(B, { state: "idle", since: 200 }));
    await settle(TRACK_INTERVAL_MS);
    expect(waiting()).toBe("finished");
  });

  it("passes on once what Claude calls the user for", async () => {
    const notify = vi.fn(async (_: TerminalNotification) => undefined);
    setNotificationsApi({ notify });
    openTerminals("t1");
    const call = (text: string, ago = 0) => ({ text, at: Date.now() - ago });
    const old = call("Yesterday", 60_000);
    sessionOf.mockResolvedValue(now(A, { calls: [old] }));
    show({});
    act(() => {
      terminal().markRunning("t1");
      terminal().setForegroundProcessTitle("t1", "Claude Code");
    });
    await settle();
    expect(notify).not.toHaveBeenCalled();

    const calls = [old, call("Tests are done", -4000), call("Deployed", -4500)];
    sessionOf.mockResolvedValue(now(A, { calls }));
    await settle(TRACK_INTERVAL_MS);
    const said = () =>
      notify.mock.calls.map(([{ reason, body }]) => `${reason}: ${body}`);
    expect(said()).toEqual(["message: Tests are done", "message: Deployed"]);

    // Back and forth between two conversations with /resume.
    sessionOf.mockResolvedValue(now(B, { calls: [call("Long ago", 60_000)] }));
    await settle(TRACK_INTERVAL_MS);
    sessionOf.mockResolvedValue(now(A, { calls }));
    await settle(TRACK_INTERVAL_MS);
    expect(notify).toHaveBeenCalledTimes(2);
  });

  it("passes on a call right after Claude was started", async () => {
    const notify = vi.fn(async () => undefined);
    setNotificationsApi({ notify });
    openTerminals("t1");
    sessionOf.mockResolvedValue(
      now(A, { calls: [{ text: "Here I am", at: Date.now() - 4000 }] }),
    );
    show({});
    act(() => {
      terminal().markRunning("t1");
      terminal().setForegroundProcessTitle("t1", "Claude Code");
    });
    await settle();
    expect(notify).toHaveBeenCalledOnce();
  });

  it("no longer tells what it did once nothing is known of it", async () => {
    const program = () => useAttentionStore.getState().programs.t1;
    openTerminals("t1");
    sessionOf.mockResolvedValue(now(A, { state: "blocked", since: 5 }));
    show({});
    act(() => {
      terminal().markRunning("t1");
      terminal().setForegroundProcessTitle("t1", "Claude Code");
    });
    await settle();
    expect(program()?.state).toBe("blocked");
    // Its file can be missing for a moment while it is written.
    sessionOf.mockResolvedValue(null);
    await settle(TRACK_INTERVAL_MS);
    expect(program()?.state).toBe("blocked");
    await settle(TRACK_INTERVAL_MS);
    expect(program()).toBeUndefined();
    expect(memory()?.claude).toBe(A);
  });

  it("keeps the session when the app closes", async () => {
    show({});
    act(() => {
      terminal().markRunning("t1");
      terminal().setForegroundProcessTitle("t1", "Claude Code");
    });
    await settle();
    await useSessionMemory.getState().freeze();
    act(() => terminal().markExited("t1", 0));
    expect(memory()?.claude).toBe(A);
  });

  it("keeps what is known of a terminal that is being stopped", async () => {
    show({});
    act(() => {
      terminal().markRunning("t1");
      terminal().setTitle("t1", "✳ Refund flow");
      terminal().setForegroundProcessTitle("t1", "Claude Code");
    });
    await settle();
    const known = memory();
    expect(known).toMatchObject({ claude: A, claudeTitle: "Refund flow" });
    act(() => {
      terminal().markClosing("t1");
      // Claude ends before its shell does.
      terminal().setForegroundProcessTitle("t1", null);
    });
    expect(memory()).toEqual(known);
    act(() => terminal().removeSession("t1"));
    expect(memory()).toEqual(known);
  });

  it.each<[string, (end: () => void) => Promise<void>]>([
    ["is being stopped", (end) => whileStopping("t1", async () => end())],
    [
      "was closed and could not be removed",
      async (end) => {
        terminal().markClosing("t1");
        end();
      },
    ],
  ])("keeps the session of a terminal that %s", async (_name, close) => {
    show({});
    act(() => {
      terminal().markRunning("t1");
      terminal().setForegroundProcessTitle("t1", "Claude Code");
    });
    await settle();
    await act(() => close(() => terminal().markExited("t1", 0)));
    expect(session()).toMatchObject({ status: "exited" });
    expect(memory()?.claude).toBe(A);
  });

  it("asks for a terminal that was not on screen since the page began", async () => {
    act(() => terminal().removeSession("t1"));
    show({ claude: A, claudeTitle: "Refund flow" });
    await lookOnceMore("t1");
    expect(memory()).toEqual({ claude: A, claudeTitle: "Refund flow" });
    sessionOf.mockResolvedValue(now(B));
    await lookOnceMore("t1");
    expect(memory()).toEqual({ claude: B });
    sessionOf.mockResolvedValue(null);
    await lookOnceMore("t1");
    expect(memory()).toEqual({ claude: B });
  });

  it("takes the answer when the terminal comes on screen meanwhile", async () => {
    act(() => terminal().removeSession("t1"));
    show({ claude: A });
    let answer: (claude: ClaudeNow) => void = () => undefined;
    sessionOf.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
    const look = lookOnceMore("t1");
    act(() => terminal().ensureSession("t1", "p1"));
    answer(now(B));
    await look;
    expect(memory()?.claude).toBe(B);
  });

  it("drops an answer that comes after the last look", async () => {
    act(() => terminal().removeSession("t1"));
    show({ claude: A });
    let answer: (claude: ClaudeNow) => void = () => undefined;
    sessionOf.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
    const look = lookOnceMore("t1");
    await settle(LAST_LOOK_MS);
    await look;
    answer(now(B, { state: "blocked" }));
    await settle();
    expect(memory()?.claude).toBe(A);
  });

  it("gives a second try all of its time", async () => {
    show({ claude: A });
    act(() => terminal().markRunning("t1"));
    await act(() => resumeClaude("t1"));
    await settle(START_TIMEOUT_MS - 1000);
    expect(useClaudeResume.getState().tries.t1).toBe("started");
    act(() => forgetResume("t1"));
    await act(() => resumeClaude("t1"));
    expect(useClaudeResume.getState().tries.t1).toBe("started");
    await settle(2000);
    expect(useClaudeResume.getState().tries.t1).toBe("started");
    await settle(START_TIMEOUT_MS);
    expect(useClaudeResume.getState().tries.t1).toBeUndefined();
  });

  it("ignores an answer about the shell before another one", async () => {
    let answer: (claude: ClaudeNow) => void = () => undefined;
    sessionOf.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
    show({});
    act(() => {
      terminal().markRunning("t1");
      terminal().setForegroundProcessTitle("t1", "Claude Code");
    });
    launches = 2;
    answer(now(B));
    await settle();
    expect(memory()?.claude).toBeUndefined();
  });

  it("looks once more before the app closes, but not for long", async () => {
    show({});
    act(() => {
      terminal().markRunning("t1");
      terminal().setForegroundProcessTitle("t1", "Claude Code");
    });
    await settle();
    sessionOf.mockResolvedValue(now(B));
    await freezeSessions();
    expect(memory()?.claude).toBe(B);

    useSessionMemory.getState().thaw();
    sessionOf.mockReturnValue(new Promise(() => undefined));
    const done = vi.fn();
    void freezeSessions().then(done);
    await settle(LAST_LOOK_MS);
    expect(done).toHaveBeenCalled();
  });

  it("keeps the last look when the usual one falls into it", async () => {
    show({});
    act(() => {
      terminal().markRunning("t1");
      terminal().setForegroundProcessTitle("t1", "Claude Code");
    });
    await settle();
    let answer: (claude: ClaudeNow) => void = () => undefined;
    sessionOf.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
    sessionOf.mockReturnValue(new Promise(() => undefined));
    const frozen = freezeSessions();
    void trackClaude();
    answer(now(B));
    await frozen;
    expect(memory()?.claude).toBe(B);
  });

  it("ignores an older answer that comes last", async () => {
    let answer: (claude: ClaudeNow) => void = () => undefined;
    sessionOf.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
    show({});
    act(() => {
      terminal().markRunning("t1");
      terminal().setForegroundProcessTitle("t1", "Claude Code");
    });
    sessionOf.mockResolvedValue(now(B));
    await settle(SLOW_LOOK_MS + TRACK_INTERVAL_MS);
    answer(now(A));
    await settle();
    expect(memory()?.claude).toBe(B);
  });

  it("waits for an answer before it asks again", async () => {
    let answer: (claude: ClaudeNow) => void = () => undefined;
    sessionOf.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
    show({});
    act(() => {
      terminal().markRunning("t1");
      terminal().setForegroundProcessTitle("t1", "Claude Code");
    });
    await settle(TRACK_INTERVAL_MS * 2);
    expect(sessionOf).toHaveBeenCalledOnce();
    answer(now(B));
    await settle();
    expect(memory()?.claude).toBe(B);
    await settle(TRACK_INTERVAL_MS);
    expect(sessionOf).toHaveBeenCalledTimes(2);
  });

  it("asks anew for another Claude, and ignores the answer about the last", async () => {
    let answer: (claude: ClaudeNow) => void = () => undefined;
    sessionOf.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
    sessionOf.mockReturnValueOnce(new Promise(() => undefined));
    show({});
    act(() => {
      terminal().markRunning("t1");
      terminal().setForegroundProcessTitle("t1", "Claude Code");
      terminal().setForegroundProcessTitle("t1", null);
      terminal().setForegroundProcessTitle("t1", "Claude Code");
    });
    expect(sessionOf).toHaveBeenCalledTimes(2);
    answer(now(A));
    await settle();
    expect(memory()?.claude).toBeUndefined();
  });

  it("ignores an answer that comes after it ended", async () => {
    let answer: (claude: ClaudeNow) => void = () => undefined;
    sessionOf.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    show({});
    act(() => {
      terminal().markRunning("t1");
      terminal().setForegroundProcessTitle("t1", "Claude Code");
      terminal().setForegroundProcessTitle("t1", null);
    });
    answer(now(A));
    await settle();
    expect(memory()?.claude).toBeUndefined();
  });
});
