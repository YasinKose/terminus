import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  resetSessionMemoryForTests,
  setSessionMemoryApi,
  useSessionMemory,
} from "@/features/sessions/sessionMemory";
import * as actions from "@/features/sessions/sessionActions";
import * as live from "@/features/terminal/liveSession";
import {
  resetTerminalStoreForTests,
  useTerminalStore,
} from "@/features/terminal/terminalStore";
import type { ClaudeApi, ClaudeResume } from "@/lib/tauri/claude";
import { ClaudeSessionHost, TRACK_INTERVAL_MS } from "./ClaudeSessionHost";
import {
  forgetResume,
  freezeSessions,
  LAST_LOOK_MS,
  resetClaudeResumeForTests,
  setClaudeApi,
  START_TIMEOUT_MS,
  trackClaude,
  useClaudeResume,
} from "./resume";
import { ResumeBar } from "./ResumeBar";

const A = "0b9d6a52-6c1e-4a53-9d0a-0f0c6f4f1a01";
const B = "0b9d6a52-6c1e-4a53-9d0a-0f0c6f4f1a02";
const resume = vi.fn<ClaudeApi["resume"]>();
const sessionOf = vi.fn<ClaudeApi["sessionOf"]>();
let launches = 1;
const memory = () => useSessionMemory.getState().entries.t1;
const terminal = () => useTerminalStore.getState();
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
  setSessionMemoryApi({ saveSetting: async () => undefined });
  setClaudeApi({
    resume,
    sessionOf,
    listSessions: async () => ({ available: true, sessions: [] }),
    endSession: async () => true,
    searchSessions: async () => ({ state: "cancelled" }),
    findTerminals: async () => ({ state: "cancelled" }),
    cancelSearch: async () => undefined,
    findText: async () => ({}),
  });
  resume.mockReset().mockResolvedValue("started");
  sessionOf.mockReset().mockResolvedValue(A);
  launches = 1;
  vi.spyOn(live, "findLiveSession").mockReturnValue({
    launches: () => launches,
  } as Partial<live.LiveSession> as live.LiveSession);
  terminal().ensureSession("t1", "p1");
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.useRealTimers();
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
    expect(resume).toHaveBeenCalledExactlyOnceWith("t1", A, false);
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
  ])("explains %s", async (result, text, canRetry) => {
    resume.mockResolvedValue(result);
    show({ claude: A });
    act(() => terminal().markRunning("t1"));
    fireEvent.click(continueButton()!);
    await settle();
    expect(screen.getByRole("status")).toHaveTextContent(text);
    expect(continueButton() !== null).toBe(canRetry);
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

describe("an imported session that cannot go on by itself", () => {
  it.each<ClaudeResume>(["busy", "unfinished"])(
    "is offered without a complaint when the shell is %s",
    async (result) => {
      resume.mockResolvedValue(result);
      show({ claude: A, claudeTitle: "Refund flow", autoResume: true });
      act(() => terminal().markRunning("t1"));
      await settle();
      expect(resume).toHaveBeenCalledExactlyOnceWith("t1", A, true);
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

    sessionOf.mockResolvedValue(B);
    await settle(TRACK_INTERVAL_MS);
    expect(memory()?.claude).toBe(B);

    act(() => terminal().setForegroundProcessTitle("t1", null));
    expect(memory()?.claude).toBeUndefined();
    expect(memory()?.title).toBeUndefined();
    expect(terminal().sessions.t1?.title).toBe("Terminal");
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

  it("looks once more before the app closes, but not for long", async () => {
    show({});
    act(() => {
      terminal().markRunning("t1");
      terminal().setForegroundProcessTitle("t1", "Claude Code");
    });
    await settle();
    sessionOf.mockResolvedValue(B);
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
    let answer: (id: string) => void = () => undefined;
    sessionOf.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
    sessionOf.mockReturnValue(new Promise(() => undefined));
    const frozen = freezeSessions();
    void trackClaude();
    answer(B);
    await frozen;
    expect(memory()?.claude).toBe(B);
  });

  it("ignores an older answer that comes last", async () => {
    let answer: (id: string) => void = () => undefined;
    sessionOf.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
    show({});
    act(() => {
      terminal().markRunning("t1");
      terminal().setForegroundProcessTitle("t1", "Claude Code");
    });
    sessionOf.mockResolvedValue(B);
    await settle(TRACK_INTERVAL_MS);
    answer(A);
    await settle();
    expect(memory()?.claude).toBe(B);
  });

  it("ignores an answer that comes after it ended", async () => {
    let answer: (id: string) => void = () => undefined;
    sessionOf.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    show({});
    act(() => {
      terminal().markRunning("t1");
      terminal().setForegroundProcessTitle("t1", "Claude Code");
      terminal().setForegroundProcessTitle("t1", null);
    });
    answer(A);
    await settle();
    expect(memory()?.claude).toBeUndefined();
  });
});
