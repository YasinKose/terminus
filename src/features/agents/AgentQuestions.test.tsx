import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { toast } from "sonner";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  resetClaudeResumeForTests,
  setClaudeApi,
} from "@/features/claude/resume";
import {
  resetAttentionForTests,
  useAttentionStore,
} from "@/features/notifications/attention";
import { Toaster } from "@/components/ui/sonner";
import { createTerminalLeaf } from "@/features/panes/model";
import { useProjectStore } from "@/features/projects/projectStore";
import {
  resetTerminalStoreForTests,
  useTerminalStore,
} from "@/features/terminal/terminalStore";
import { useUiStore } from "@/features/ui/uiStore";
import { useWorkspaceStore } from "@/features/workspaces/workspaceStore";
import type { AgentQuestion, ClaudeAsks, ClaudeLook } from "@/lib/tauri/claude";
import { fakeClaudeApi } from "@/test/claudeApi";
import { AgentQuestions } from "./AgentQuestions";
import { openItsQuestion } from "./openQuestions";
import type * as Pass from "./pass";
import { GRACE_MS } from "./useMeantKeys";

const { passMessage, passAnswers, goToTerminal } = vi.hoisted(() => ({
  passMessage: vi.fn<typeof Pass.passMessage>(),
  passAnswers: vi.fn<typeof Pass.passAnswers>(),
  goToTerminal: vi.fn(),
}));
let shown: string | null = null;
vi.mock("./pass", async (original) => ({
  ...(await original<typeof Pass>()),
  passMessage,
  passAnswers,
}));
vi.mock("@/features/notifications/goToTerminal", () => ({
  goToTerminal,
  shownTerminal: () => shown,
}));

const question = (more: Partial<AgentQuestion> = {}): AgentQuestion => ({
  question: "Where should refunds live?",
  header: "Refunds",
  multiSelect: false,
  options: [
    { label: "A table", description: "Of its own" },
    { label: "The order", description: "" },
  ],
  hasPreview: false,
  ...more,
});
const HOW = question({
  question: "How can they pay?",
  multiSelect: true,
  options: ["Card", "Cash", "Points"].map((label) => ({
    label,
    description: "",
  })),
});
const questions = (call: string, ...some: AgentQuestion[]): ClaudeAsks => ({
  kind: "questions",
  call,
  before: "There are two ways.",
  questions: some.length > 0 ? some : [question()],
});
const looks: Record<string, ClaudeLook | null> = {};
const asks = (
  id: string,
  what: ClaudeAsks | null,
  more: Partial<ClaudeLook> = {},
) => {
  looks[id] = {
    claude: `s-${id}`,
    process: `p-${id}`,
    state: "blocked",
    since: 5,
    asks: what,
    typed: 3,
    canType: true,
    ...more,
  };
};
const now = Date.now.bind(Date);
let ahead = 0;
/** The keys of the user come late enough, without a test waiting for it. */
const wait = () => (ahead += GRACE_MS);
const press = (key: string, more = {}) =>
  fireEvent.keyDown(document.activeElement!, { key, ...more });
const enter = () => {
  wait();
  press("Enter");
};
const isOpen = () => useUiStore.getState().questions !== null;
const open = async (heading: string | RegExp, first?: string) => {
  render(<AgentQuestions />);
  act(() => useUiStore.getState().openQuestions(first));
  await screen.findByRole("heading", { name: heading });
};
const options = (selected: boolean) =>
  screen
    .queryAllByRole("option", { selected })
    .map(({ textContent }) => textContent);
const own = () => screen.getByRole("textbox", { name: "Your own answer" });
const explain = vi.fn();
const look = vi.fn(async (id: string) => looks[id] ?? null);

beforeEach(() => {
  vi.spyOn(Date, "now").mockImplementation(() => now() + ahead);
  for (const id of Object.keys(looks)) delete looks[id];
  passMessage.mockReset().mockResolvedValue("done");
  passAnswers.mockReset().mockResolvedValue("done");
  goToTerminal.mockReset();
  explain.mockReset().mockResolvedValue({
    state: "found",
    matches: [],
    reply: "It asks where.",
    isAnswer: true,
    tell: null,
  });
  setClaudeApi(
    fakeClaudeApi({ look, explain }),
  );
  useProjectStore.setState({
    projects: [
      {
        id: "p1",
        displayName: "Shop",
        canonicalPath: "/shop",
        color: "#fff",
        createdAt: 0,
        updatedAt: 0,
        lastActiveWorkspaceId: null,
      },
    ],
    activeProjectId: "p1",
  });
  useWorkspaceStore.setState({
    workspaces: ["a", "b", "c"].map((id, position) => ({
      id: `w-${id}`,
      projectId: "p1",
      name: `${id} area`,
      position,
      rootJson: JSON.stringify(
        createTerminalLeaf(id, { titleOverride: `${id} terminal` }),
      ),
      activePaneId: id,
      createdAt: 0,
      updatedAt: 0,
      initialized: true,
    })),
    activeWorkspaceId: "w-a",
  });
  resetTerminalStoreForTests();
  const store = useTerminalStore.getState();
  for (const id of ["a", "b", "c"]) {
    store.ensureSession(id, "p1");
    store.setForegroundProcessTitle(id, "Claude Code");
  }
  useAttentionStore.setState({
    waiting: { a: "blocked", b: "blocked", c: "finished" },
    since: { a: Date.now() - 1_000, b: Date.now() - 200_000, c: 1 },
  });
});

afterEach(() => {
  act(() => useUiStore.setState({ questions: null }));
  cleanup();
  resetClaudeResumeForTests();
  resetAttentionForTests();
  vi.restoreAllMocks();
});

describe("the window with the questions of agents", () => {
  it("begins with the one that waits longest, and goes on to the next", async () => {
    const success = vi.spyOn(toast, "success");
    asks("a", questions("call-a", HOW));
    asks("b", questions("call-b"));
    asks("c", { kind: "text", text: "All done. Shall I push?" });
    await open("Where should refunds live?");
    expect(screen.getByText("b terminal")).toBeVisible();
    expect(screen.getByText("Shop")).toBeVisible();
    expect(screen.getByText(/has waited for 3 minutes/)).toBeVisible();
    expect(screen.getByText("1 of 3 questions")).toBeVisible();
    expect(screen.getByText("There are two ways.")).toBeVisible();
    expect(options(true)).toEqual(["1A tableOf its own"]);

    press("2");
    expect(options(true)).toEqual(["2The order"]);
    enter();
    await screen.findByRole("heading", { name: "How can they pay?" });
    expect(passAnswers).toHaveBeenCalledExactlyOnceWith(
      "b",
      "s-b",
      looks.b!.asks,
      [{ chosen: [2], own: null }],
    );
    expect(success).toHaveBeenCalledWith("Passed on: b terminal");
    expect(screen.getByText("2 of 3 questions")).toBeVisible();

    // Meant for the one before.
    press("Enter");
    press("Enter", { repeat: true });
    fireEvent.click(screen.getByRole("button", { name: "Answer" }));
    expect(passAnswers).toHaveBeenCalledTimes(1);
    press("3");
    press("1");
    expect(options(true)).toEqual(["Card", "Points"]);
    press("ArrowDown");
    press("ArrowDown");
    press(" ");
    press("ArrowUp");
    press(" ");
    expect(options(true)).toEqual(["Card", "Cash"]);
    enter();
    await waitFor(() => expect(passAnswers).toHaveBeenCalledTimes(2));
    expect(passAnswers.mock.calls[1]![3]).toEqual([
      { chosen: [1, 2], own: null },
    ]);

    // The last one asks in its text, and is answered in words.
    expect(await screen.findByText("All done. Shall I push?")).toBeVisible();
    expect(own()).toHaveFocus();
    enter();
    expect(passMessage).not.toHaveBeenCalled();
    fireEvent.change(own(), { target: { value: "Yes, push." } });
    press("Enter", { shiftKey: true });
    expect(passMessage).not.toHaveBeenCalled();
    press("Enter");
    await waitFor(() => expect(isOpen()).toBe(false));
    expect(passMessage).toHaveBeenCalledExactlyOnceWith("c", "Yes, push.", {
      claude: "s-c",
      process: "p-c",
      since: 5,
    });
    expect(goToTerminal).not.toHaveBeenCalled();
  });

  it("takes an answer in the user's own words", async () => {
    asks("b", questions("call-b"));
    await open("Where should refunds live?");
    press("3");
    expect(own()).toHaveFocus();
    expect(options(true)).toEqual([]);
    enter();
    expect(passAnswers).not.toHaveBeenCalled();
    // Numbers are part of the text here.
    press("1");
    fireEvent.change(own(), { target: { value: "In 2 places." } });
    press("Enter", { keyCode: 229 });
    expect(passAnswers).not.toHaveBeenCalled();
    press("Enter");
    press("Enter");
    await waitFor(() => expect(isOpen()).toBe(false));
    expect(passAnswers).toHaveBeenCalledTimes(1);
    expect(passAnswers.mock.calls[0]![3]).toEqual([
      { chosen: [], own: "In 2 places." },
    ]);
  });

  it("leaves what was written when the user goes back to the options", async () => {
    asks("b", questions("call-b"));
    await open("Where should refunds live?");
    fireEvent.focus(own());
    fireEvent.change(own(), { target: { value: "Both" } });
    act(() => own().focus());
    (own() as HTMLTextAreaElement).setSelectionRange(0, 0);
    press("ArrowUp");
    expect(options(true)).toEqual(["2The order"]);
    enter();
    await waitFor(() => expect(passAnswers).toHaveBeenCalled());
    expect(passAnswers.mock.calls[0]![3]).toEqual([{ chosen: [2], own: null }]);
  });

  it("gathers the parts of a question and sends them together", async () => {
    asks("b", questions("call-b", question(), HOW));
    await open("Where should refunds live?");
    expect(screen.getByText("1 of 2 questions")).toBeVisible();
    press("2");
    enter();
    expect(passAnswers).not.toHaveBeenCalled();
    await screen.findByRole("heading", { name: "How can they pay?" });
    expect(screen.getByRole("button", { name: "Answer" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(options(true)).toEqual(["2The order"]);
    enter();
    fireEvent.click(screen.getByRole("option", { name: "Card" }));
    fireEvent.click(screen.getByRole("option", { name: "Points" }));
    fireEvent.change(own(), { target: { value: "Bank" } });
    wait();
    fireEvent.click(screen.getByRole("button", { name: "Answer" }));
    await waitFor(() => expect(isOpen()).toBe(false));
    expect(passAnswers.mock.calls[0]![3]).toEqual([
      { chosen: [2], own: null },
      { chosen: [1, 3], own: "Bank" },
    ]);
  });

  it("writes nothing for a question that is gone, nor for the next one", async () => {
    asks("b", questions("call-b"));
    await open("Where should refunds live?");
    press("2");
    // Answered in its terminal, and it asks something else already.
    asks("b", questions("call-next", HOW));
    await screen.findByText(/no longer open/, {}, { timeout: 3_000 });
    expect(screen.queryByRole("listbox")).toBeNull();
    press("Enter");
    expect(screen.getByText("b terminal")).toBeVisible();
    enter();
    await screen.findByRole("heading", { name: "How can they pay?" });
    expect(passAnswers).not.toHaveBeenCalled();
  });

  it("knows the next question as soon as it shows that this one is gone", async () => {
    asks("b", questions("call-b"));
    await open("Where should refunds live?");
    asks("b", questions("call-next", HOW));
    // Before anything that React leaves for after the paint.
    await new Promise<void>((resolve) => {
      const observer = new MutationObserver(() => {
        if (!screen.queryByText(/no longer open/)) return;
        observer.disconnect();
        resolve();
      });
      observer.observe(document.body, { childList: true, subtree: true });
    });
    enter();
    expect(isOpen()).toBe(true);
    await screen.findByRole("heading", { name: "How can they pay?" });
  });

  it("only shows what can be answered in the terminal alone", async () => {
    asks("a", questions("call-a", question({ hasPreview: true })));
    asks("b", {
      kind: "permission",
      tool: "Bash",
      detail: "rm -rf build",
      before: null,
    });
    await open("Claude asks for permission: Bash");
    expect(screen.getByText("rm -rf build")).toBeVisible();
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(screen.queryByRole("button", { name: "Answer" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Not now" }));
    await screen.findByRole("heading", { name: "Where should refunds live?" });
    expect(screen.getByText("The order")).toBeVisible();
    expect(screen.queryByRole("listbox")).toBeNull();
    press("1");
    enter();
    expect(goToTerminal).toHaveBeenCalledExactlyOnceWith("a");
    expect(passAnswers).not.toHaveBeenCalled();
    expect(isOpen()).toBe(false);
  });

  it("shows them where nothing can be typed", async () => {
    asks("b", questions("call-b"), { canType: false });
    await open("Where should refunds live?");
    expect(
      screen.getByText("This can only be answered in the terminal."),
    ).toBeVisible();
  });

  it("explains only when the user asks for it", async () => {
    asks("b", questions("call-b"));
    await open("Where should refunds live?");
    wait();
    expect(explain).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Explain" }));
    expect(await screen.findByText("It asks where.")).toBeVisible();
    expect(explain).toHaveBeenCalledExactlyOnceWith(
      expect.any(Number),
      looks.b!.asks,
      "en",
    );
    expect(screen.queryByRole("button", { name: "Explain" })).toBeNull();
    // The keyboard is still where it was.
    press("2");
    expect(options(true)).toEqual(["2The order"]);
  });

  it("explains the part that the user sees, and only there", async () => {
    asks("b", questions("call-b", question(), HOW));
    await open("Where should refunds live?");
    fireEvent.click(screen.getByRole("button", { name: "Explain" }));
    expect(await screen.findByText("It asks where.")).toBeVisible();
    expect(explain.mock.calls[0]![1].questions).toEqual([question()]);
    press("1");
    enter();
    await screen.findByRole("heading", { name: "How can they pay?" });
    expect(screen.queryByText("It asks where.")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Explain" }));
    await waitFor(() => expect(explain).toHaveBeenCalledTimes(2));
    expect(explain.mock.calls[1]![1].questions).toEqual([HOW]);
  });

  it("stays at the answer that is on its way", async () => {
    asks("b", questions("call-b"));
    await open("Where should refunds live?");
    let finish = (_passed: "unseen") => {};
    passAnswers.mockReturnValue(new Promise((resolve) => (finish = resolve)));
    press("2");
    enter();
    press("ArrowDown");
    fireEvent.click(screen.getByRole("option", { name: /^A table/ }));
    expect(screen.getByRole("listbox")).toHaveFocus();
    expect(options(true)).toEqual(["2The order"]);
    await act(async () => finish("unseen"));
    press("ArrowDown");
    expect(own()).toHaveFocus();
  });

  it("leads to the terminal when it may be there in part", async () => {
    asks("b", questions("call-b"));
    passAnswers.mockResolvedValueOnce("unseen").mockResolvedValueOnce("half");
    await open("Where should refunds live?");
    enter();
    expect(await screen.findByText(/cannot be seen on the screen/)).toBeVisible();
    enter();
    expect(await screen.findByText(/Writing began/)).toBeVisible();
    expect(screen.queryByRole("button", { name: "Answer" })).toBeNull();
    // It is no longer open, but that is not what the user has to know.
    looks.b = null;
    const looked = look.mock.calls.length;
    await waitFor(
      () => expect(look.mock.calls.length).toBeGreaterThan(looked + 2),
      { timeout: 3_000 },
    );
    wait();
    expect(screen.getByText(/Writing began/)).toBeVisible();
    press("Enter");
    expect(goToTerminal).toHaveBeenCalledExactlyOnceWith("b");
    expect(passAnswers).toHaveBeenCalledTimes(2);
  });

  it("says so when nobody asks anything, and shows what comes", async () => {
    asks("c", null);
    render(<AgentQuestions />);
    act(() => useUiStore.getState().openQuestions());
    expect(await screen.findByText(/No new question is waiting/)).toBeVisible();
    press("Enter", { repeat: true });
    expect(isOpen()).toBe(true);
    asks("a", questions("call-a"));
    await screen.findByRole("heading", { name: /refunds/ }, { timeout: 3_000 });
  });

  it("begins with the one that the user came for", async () => {
    asks("a", questions("call-a", HOW));
    asks("b", questions("call-b"));
    await open("How can they pay?", "a");
  });

  it("opens by itself only for a question that it can take", async () => {
    shown = "a";
    asks("a", { kind: "permission", tool: null, detail: null, before: null });
    await openItsQuestion("a");
    expect(isOpen()).toBe(false);
    shown = "b";
    asks("b", questions("call-b", question({ hasPreview: true })));
    await openItsQuestion("b");
    expect(isOpen()).toBe(false);
    asks("b", questions("call-b"));
    await openItsQuestion("b");
    expect(useUiStore.getState().questions).toEqual({ first: "b" });
  });

  it("does not open by itself once the user has gone elsewhere", async () => {
    asks("b", questions("call-b"));
    shown = "b";
    const opened = openItsQuestion("b");
    shown = "a";
    await opened;
    expect(isOpen()).toBe(false);
  });

  it("keeps what was begun for a question that the user puts off", async () => {
    asks("a", questions("call-a", question(), HOW));
    asks("b", questions("call-b"));
    await open("Where should refunds live?");
    fireEvent.change(own(), { target: { value: "In two places" } });
    fireEvent.click(screen.getByRole("button", { name: "Not now" }));
    expect(await screen.findByText("a terminal")).toBeVisible();
    expect(own()).toHaveValue("");
    press("2");
    enter();
    await screen.findByRole("heading", { name: "How can they pay?" });
    press("1");
    fireEvent.click(screen.getByRole("button", { name: "Not now" }));
    expect(await screen.findByText("b terminal")).toBeVisible();
    expect(own()).toHaveValue("In two places");
    expect(own()).toHaveFocus();
    fireEvent.click(screen.getByRole("button", { name: "Not now" }));
    await screen.findByRole("heading", { name: "How can they pay?" });
    expect(options(true)).toEqual(["Card"]);
  });

  it("still shows what the user wrote for a question that is gone", async () => {
    asks("b", { kind: "text", text: "Shall I push?" });
    render(<AgentQuestions />);
    act(() => useUiStore.getState().openQuestions());
    await screen.findByText("Shall I push?");
    fireEvent.change(own(), { target: { value: "Yes, but first the tests." } });
    looks.b = null;
    await screen.findByText(/no longer open/, {}, { timeout: 3_000 });
    expect(screen.getByText("Yes, but first the tests.")).toBeVisible();
    expect(screen.queryByRole("textbox")).toBeNull();
  });

  it("does nothing more once the user has left", async () => {
    asks("b", questions("call-b"));
    await open("Where should refunds live?");
    wait();
    const card = document.activeElement!;
    // It still stands there while it fades out.
    act(() => {
      useUiStore.setState({ questions: null });
      fireEvent.keyDown(card, { key: "Enter" });
    });
    expect(passAnswers).not.toHaveBeenCalled();
  });

  it("explains a permission only when it is known what for", async () => {
    asks("b", {
      kind: "permission",
      tool: null,
      detail: null,
      before: "Now I clean up.",
    });
    await open("Claude asks for permission to do something.");
    expect(screen.queryByRole("button", { name: "Explain" })).toBeNull();
    cleanup();
    asks("b", { kind: "permission", tool: "Bash", detail: "ls", before: null });
    await open("Claude asks for permission: Bash");
    const button = screen.getByRole("button", { name: "Explain" });
    act(() => button.focus());
    fireEvent.click(button);
    expect(await screen.findByText("It asks where.")).toBeVisible();
    // Enter still does what the button on the right says.
    enter();
    expect(goToTerminal).toHaveBeenCalledExactlyOnceWith("b");
  });

  it("cannot answer in words when it is not known since when it waits", async () => {
    asks("b", { kind: "text", text: "Shall I push?" }, { since: null });
    render(<AgentQuestions />);
    act(() => useUiStore.getState().openQuestions());
    await screen.findByText("Shall I push?");
    expect(screen.queryByRole("textbox")).toBeNull();
  });

  it("says in its field what is asked", async () => {
    asks("b", questions("call-b"));
    await open("Where should refunds live?");
    expect(own()).toHaveAccessibleDescription("Where should refunds live?");
  });

  it("names what came of it when the user no longer looks", async () => {
    const error = vi.spyOn(toast, "error");
    for (const [passed, title] of [
      ["changed", "Not passed on: b terminal"],
      ["half", "Look at the terminal: b terminal"],
      ["different", "Look at the terminal: b terminal"],
    ] as const) {
      asks("b", questions("call-b"));
      await open("Where should refunds live?");
      let end = (_: typeof passed) => {};
      passAnswers.mockReturnValue(new Promise((resolve) => (end = resolve)));
      enter();
      act(() => useUiStore.setState({ questions: null }));
      await act(async () => end(passed));
      expect(error).toHaveBeenLastCalledWith(title, expect.anything());
      cleanup();
    }
  });

  it("stays open when the user closes a message in the corner", async () => {
    asks("b", questions("call-b"));
    render(<Toaster />);
    await open("Where should refunds live?");
    act(() => void toast.success("Passed on: a terminal"));
    const message = await screen.findByText("Passed on: a terminal");
    expect(message.closest("[data-sonner-toaster]")).toHaveClass(
      "pointer-events-auto",
    );
    // Radix listens only from the next moment on.
    await act(() => new Promise((resolve) => setTimeout(resolve, 5)));
    // jsdom does not have it.
    message.setPointerCapture = vi.fn();
    fireEvent.pointerDown(message);
    fireEvent.click(message);
    expect(isOpen()).toBe(true);
    fireEvent.pointerDown(document.body);
    await waitFor(() => expect(isOpen()).toBe(false));
  });
});
