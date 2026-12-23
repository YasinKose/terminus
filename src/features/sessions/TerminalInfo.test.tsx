import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  resetClaudeResumeForTests,
  setClaudeApi,
} from "@/features/claude/resume";
import {
  resetAttentionForTests,
  useAttentionStore,
} from "@/features/notifications/attention";
import { useTerminalStore } from "@/features/terminal/terminalStore";
import { useUiStore } from "@/features/ui/uiStore";
import type { ClaudeApi, ClaudeQuote, ClaudeRecap } from "@/lib/tauri/claude";
import { resetSessionMemoryForTests, useSessionMemory } from "./sessionMemory";
import { LOOK_AGAIN_MS, TerminalInfo } from "./TerminalInfo";

const ID = "0b9d6a52-6c1e-4a53-9d0a-0f0c6f4f1a01";
const OTHER = "0b9d6a52-6c1e-4a53-9d0a-0f0c6f4f1a02";
const recap = vi.fn<ClaudeApi["recap"]>();
const sessionOf = vi.fn<ClaudeApi["sessionOf"]>();

const quote = (text: string, minutes: number, fromUser = false): ClaudeQuote => ({
  text,
  fromUser,
  // The clock of the page can be some seconds behind.
  at: Date.now() - (minutes + 0.5) * 60_000,
});
const nothing: ClaudeRecap = { summary: null, asked: null, told: null };
const runs = (program: string | null) => {
  const store = useTerminalStore.getState();
  store.ensureSession("t", "shop");
  store.markRunning("t", "/shop/api");
  store.setForegroundProcessTitle("t", program);
};
const claudeIs = (claude: string) => {
  sessionOf.mockResolvedValue({ id: claude, state: null, since: null } as never);
  act(() => useSessionMemory.setState({ entries: { t: { claude } } }));
};

beforeEach(() => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  // Without a layout every mark would count as off the screen.
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(
    new DOMRect(100, 100, 20, 20),
  );
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(800);
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(600);
  recap.mockReset().mockResolvedValue(nothing);
  sessionOf.mockReset().mockResolvedValue(null);
  resetAttentionForTests();
  resetSessionMemoryForTests();
  setClaudeApi({ recap, sessionOf } as Partial<ClaudeApi> as ClaudeApi);
  useTerminalStore.setState({ sessions: {} });
  useUiStore.setState({ shownInfo: {} });
});
afterEach(() => {
  cleanup();
  resetClaudeResumeForTests();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const mark = () => screen.getByRole("button");
const card = () => screen.findByRole("tooltip");
const open = () => {
  render(
    <TooltipProvider delayDuration={0}>
      <TerminalInfo sessionId="t" title="Refunds" />
    </TooltipProvider>,
  );
  fireEvent.focus(mark());
  return card();
};

it("sums up what Claude does there, and reads that only when it is opened", async () => {
  runs("Claude Code");
  claudeIs(ID);
  recap.mockResolvedValue({
    summary: quote("Goal: refunds. Next: run the tests.", 5),
    asked: quote("Also in the app", 3, true),
    told: quote("I look at the app now", 2),
  });
  useAttentionStore.setState({
    waiting: { t: "blocked" },
    since: { t: Date.now() - 4.5 * 60_000 },
    programs: { t: { state: "blocked", message: "Deploy it?", since: null } },
  } as never);
  render(
    <TooltipProvider>
      <TerminalInfo sessionId="t" title="Refunds" />
    </TooltipProvider>,
  );
  expect(mark()).toHaveAccessibleName("What happens here: Refunds");
  expect(recap).not.toHaveBeenCalled();

  fireEvent.focus(mark());
  const text = within(await card());
  expect(await text.findByText("Goal: refunds. Next: run the tests.")).toBeTruthy();
  expect(recap).toHaveBeenCalledExactlyOnceWith("t", ID);
  const all = (await card()).textContent;
  expect(all).toContain("Waiting for your answer · 4 min · Deploy it?");
  expect(all).toContain("Claude's summary · 5 min. ago");
  expect(all).toContain("What you wrote last · 3 min. agoAlso in the app");
  expect(all).toContain("What Claude wrote last · 2 min. agoI look at the app now");
  expect(all).toContain("/shop/api");
  expect(all).not.toContain("not running");
});

it("leaves out what the summary has in it already", async () => {
  runs("Claude Code");
  claudeIs(ID);
  recap.mockResolvedValue({
    ...nothing,
    summary: quote("Goal: refunds.", 1),
    told: quote("All tests pass", 9),
  });
  const text = within(await open());
  expect(await text.findByText("Goal: refunds.")).toBeTruthy();
  expect(text.queryByText("All tests pass")).toBeNull();
});

it("says when Claude has ended, and when there is nothing to tell", async () => {
  runs(null);
  claudeIs(ID);
  recap.mockResolvedValue(null);
  const text = within(await open());
  expect(
    await text.findByText("Nothing has been written in this session yet."),
  ).toBeTruthy();
  expect(text.getByText(/^Claude is not running here now/)).toBeTruthy();
});

it("asks for nothing in a terminal without Claude", async () => {
  runs(null);
  const text = within(await open());
  expect(
    text.getByText("There is no Claude session in this terminal."),
  ).toBeTruthy();
  expect(text.getByText("/shop/api")).toBeTruthy();
  expect(recap).not.toHaveBeenCalled();
});

it("never shows one session under the name of another", async () => {
  runs("Claude Code");
  claudeIs(ID);
  recap.mockResolvedValueOnce({ ...nothing, told: quote("Of the first", 1) });
  await open();
  await waitFor(async () =>
    expect((await card()).textContent).toContain("Of the first"),
  );
  recap.mockReturnValue(new Promise(() => undefined));
  claudeIs(OTHER);
  await waitFor(() => expect(recap).toHaveBeenLastCalledWith("t", OTHER));
  const all = (await card()).textContent;
  expect(all).not.toContain("Of the first");
  expect(all).toContain("Reading the conversation…");
});

it("says so when the conversation cannot be read", async () => {
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  runs("Claude Code");
  claudeIs(ID);
  recap.mockRejectedValue(new Error("no"));
  const text = within(await open());
  expect(await text.findByText("The conversation could not be read.")).toBeTruthy();
});

it("goes by the session that is open now, not by the one before it", async () => {
  runs("Claude Code");
  claudeIs(ID);
  sessionOf.mockResolvedValue({ id: OTHER, state: null, since: null } as never);
  recap.mockResolvedValue({ ...nothing, told: quote("Of the second", 1) });
  const text = within(await open());
  expect(await text.findByText("Of the second")).toBeTruthy();
  expect(recap).toHaveBeenCalledExactlyOnceWith("t", OTHER);
});

it("tells nothing about an earlier session when nobody knows which one is open", async () => {
  runs("Claude Code");
  claudeIs(ID);
  sessionOf.mockResolvedValue(null);
  const text = within(await open());
  expect(await text.findByText(/^Claude runs here, but which/)).toBeTruthy();
  expect(recap).not.toHaveBeenCalled();
});

it("looks again while it stays open, and never after that", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  runs("Claude Code");
  claudeIs(ID);
  recap.mockResolvedValueOnce({ ...nothing, told: quote("First", 1) });
  const text = within(await open());
  expect(await text.findByText("First")).toBeTruthy();
  recap.mockResolvedValue({ ...nothing, told: quote("Second", 0) });
  await act(() => vi.advanceTimersByTimeAsync(LOOK_AGAIN_MS));
  expect(text.getByText("Second")).toBeTruthy();

  fireEvent.keyDown(document.body, { key: "Escape" });
  const looks = recap.mock.calls.length;
  await act(() => vi.advanceTimersByTimeAsync(3 * LOOK_AGAIN_MS));
  expect(recap).toHaveBeenCalledTimes(looks);
});

it("leaves the keyboard where it is, and closes with an Escape that stops nothing", async () => {
  runs(null);
  const terminal = document.createElement("textarea");
  const typed = vi.fn();
  terminal.addEventListener("keydown", typed);
  document.body.append(terminal);
  await open();
  expect(fireEvent.pointerDown(mark())).toBe(false);
  expect(screen.getByRole("tooltip")).toBeTruthy();
  fireEvent.keyDown(terminal, { key: "Escape" });
  await waitFor(() => expect(screen.queryByRole("tooltip")).toBeNull());
  expect(typed).not.toHaveBeenCalled();
  fireEvent.keyDown(terminal, { key: "Escape" });
  expect(typed).toHaveBeenCalledOnce();
  terminal.remove();
});

it("stays while the user works, until it is hidden", async () => {
  runs(null);
  const terminal = document.createElement("textarea");
  const typed = vi.fn();
  terminal.addEventListener("keydown", typed);
  document.body.append(terminal);
  render(
    <TooltipProvider delayDuration={0}>
      <TerminalInfo sessionId="t" title="Refunds" />
    </TooltipProvider>,
  );
  fireEvent.click(mark());
  await card();
  expect(mark()).toHaveAttribute("aria-pressed", "true");
  fireEvent.pointerDown(document.body);
  fireEvent.keyDown(terminal, { key: "Escape" });
  expect(typed).toHaveBeenCalledOnce();
  expect(screen.getByRole("tooltip")).toBeTruthy();
  fireEvent.click(mark());
  await waitFor(() => expect(screen.queryByRole("tooltip")).toBeNull());
  terminal.remove();
});
