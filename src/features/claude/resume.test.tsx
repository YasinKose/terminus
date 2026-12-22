import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  resetSessionMemoryForTests,
  setSessionMemoryApi,
  useSessionMemory,
} from "@/features/sessions/sessionMemory";
import * as live from "@/features/terminal/liveSession";
import {
  resetTerminalStoreForTests,
  useTerminalStore,
} from "@/features/terminal/terminalStore";
import type { ClaudeApi, ClaudeResume } from "@/lib/tauri/claude";
import { ClaudeSessionHost, TRACK_INTERVAL_MS } from "./ClaudeSessionHost";
import {
  resetClaudeResumeForTests,
  setClaudeApi,
  START_TIMEOUT_MS,
} from "./resume";
import { ResumeBar } from "./ResumeBar";

const A = "0b9d6a52-6c1e-4a53-9d0a-0f0c6f4f1a01";
const B = "0b9d6a52-6c1e-4a53-9d0a-0f0c6f4f1a02";
const resume = vi.fn<ClaudeApi["resume"]>();
const sessionOf = vi.fn<ClaudeApi["sessionOf"]>();
const whenQuiet = vi.fn<live.LiveSession["whenQuiet"]>(async () => true);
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
  });
  resume.mockReset().mockResolvedValue("started");
  sessionOf.mockReset().mockResolvedValue(A);
  whenQuiet.mockClear();
  vi.spyOn(live, "findLiveSession").mockReturnValue({
    whenQuiet,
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
    expect(whenQuiet).toHaveBeenCalledBefore(resume);
    expect(resume).toHaveBeenCalledExactlyOnceWith("t1", A);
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
    ["busy", /End the program/, true],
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

  it("types nothing into a shell that is still starting", async () => {
    whenQuiet.mockResolvedValueOnce(false);
    show({ claude: A });
    act(() => terminal().markRunning("t1"));
    fireEvent.click(continueButton()!);
    await settle();
    expect(resume).not.toHaveBeenCalled();
    expect(continueButton()).toBeVisible();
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
