import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  resetClaudeResumeForTests,
  setClaudeApi,
} from "@/features/claude/resume";
import {
  resetAttentionForTests,
  useAttentionStore,
} from "@/features/notifications/attention";
import { goToTerminal } from "@/features/notifications/goToTerminal";
import type { ProgramActivity } from "@/features/notifications/programStatus";
import { createTerminalLeaf, type TerminalLeaf } from "@/features/panes/model";
import {
  resetSessionMemoryForTests,
  setSessionMemoryApi,
  useSessionMemory,
  type JiraLink,
} from "@/features/sessions/sessionMemory";
import { LOOK_AGAIN_MS } from "@/features/sessions/TerminalInfo";
import {
  resetTerminalStoreForTests,
  useTerminalStore,
} from "@/features/terminal/terminalStore";
import { useUiStore } from "@/features/ui/uiStore";
import { useWorkspaceStore } from "@/features/workspaces/workspaceStore";
import type { ClaudeApi, ClaudeAsks, ClaudeLook } from "@/lib/tauri/claude";
import { fakeClaudeApi } from "@/test/claudeApi";
import { CLAUDE_ID, SITE } from "@/test/jiraApi";
import { LinkedTerminal } from "./LinkedTerminal";

vi.mock("@/features/notifications/goToTerminal", async (original) => ({
  ...(await original<object>()),
  goToTerminal: vi.fn(),
}));

type ProgramState = ProgramActivity["state"];

const link: JiraLink = { site: SITE, key: "ABC-1", title: "Refund twice" };
const known = { claude: CLAUDE_ID, claudeTitle: "Refund flow" };
const recap = vi.fn<ClaudeApi["recap"]>();
const look = vi.fn<ClaudeApi["look"]>();
const openQuestions = vi.fn<(sessionId?: string) => void>();
const onGiveAgain = vi.fn();
const onChangeStatus = vi.fn();

const memory = () => useSessionMemory.getState();
const terminal = () => useTerminalStore.getState();
const settle = (ms = 0) => act(() => vi.advanceTimersByTimeAsync(ms));

const told = (text: string) => ({
  summary: null,
  asked: null,
  told: { text, fromUser: false, at: null },
});
const asking = (asks: ClaudeAsks | null): ClaudeLook => ({
  claude: CLAUDE_ID,
  process: "1",
  state: "blocked",
  since: 5,
  asks,
  typed: 0,
  canType: true,
});

function place(leaf: Partial<TerminalLeaf> = {}, workspace = "w1") {
  useWorkspaceStore.setState({
    workspaces: [
      {
        id: workspace,
        projectId: "shop",
        name: workspace,
        rootJson: JSON.stringify(
          createTerminalLeaf("t", { titleOverride: "Refunds", ...leaf }),
        ),
        activePaneId: null,
        position: 0,
        createdAt: 0,
        updatedAt: 0,
        initialized: true,
      },
    ],
  });
}
function runs(program: string | null = "Claude Code") {
  terminal().ensureSession("t", "shop");
  terminal().markRunning("t", "/shop");
  terminal().setForegroundProcessTitle("t", program);
}
function claudeIs(state: ProgramState | null, message: string | null = null) {
  runs();
  const programs = state ? { t: { state, message, since: Date.now() } } : {};
  const waits = state === "blocked" || state === "finished";
  useAttentionStore.setState({
    programs,
    waiting: waits ? { t: state } : {},
  } as never);
}

const draw = (props: Partial<Parameters<typeof LinkedTerminal>[0]> = {}) => {
  const view = (more: typeof props) => (
    <TooltipProvider>
      <aside data-jira-detail>
        <div role="group" aria-label="ABC-1" tabIndex={0} />
        <LinkedTerminal sessionId="t" compact={false} {...more} />
      </aside>
    </TooltipProvider>
  );
  const { rerender } = render(view(props));
  return (more: typeof props) => rerender(view(more));
};
const region = () =>
  screen.getByRole("region", { name: "Terminal of this issue" });
const button = (name: string) => screen.getByRole("button", { name });
const names = () =>
  within(region())
    .getAllByRole("button")
    .map((one) => one.textContent);

beforeEach(() => {
  vi.useFakeTimers();
  // Without a layout nothing would count as seen.
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(
    new DOMRect(0, 0, 300, 20),
  );
  vi.mocked(goToTerminal).mockReset();
  for (const mock of [openQuestions, onGiveAgain, onChangeStatus]) {
    mock.mockReset();
  }
  recap.mockReset().mockResolvedValue(told("All tests are green."));
  look.mockReset().mockResolvedValue(null);
  resetTerminalStoreForTests();
  resetAttentionForTests();
  resetSessionMemoryForTests();
  setSessionMemoryApi({ saveSetting: async () => undefined });
  resetClaudeResumeForTests();
  setClaudeApi(
    fakeClaudeApi({
      recap,
      look,
      sessionOf: async () => ({
        id: CLAUDE_ID,
        state: null,
        since: null,
        calls: [],
      }),
    }),
  );
  useUiStore.setState({ openQuestions });
  useSessionMemory.setState({
    entries: { t: { title: "Refunds", ...known, jira: link } },
  });
  place();
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.useRealTimers();
  useWorkspaceStore.setState({ workspaces: [] });
});

describe("beside the issue", () => {
  it("says what a Claude that works wrote last", async () => {
    claudeIs("working");
    draw({ onGiveAgain, onChangeStatus });
    await settle();
    expect(region()).toHaveTextContent("Refunds");
    expect(region()).toHaveTextContent("Working");
    expect(region()).toHaveTextContent("All tests are green.");
    expect(recap).toHaveBeenCalledTimes(1);
    expect(recap).toHaveBeenCalledWith("t", CLAUDE_ID);
    expect(names()).toEqual(["Go to terminal", "Unlink"]);
    fireEvent.click(button("Go to terminal"));
    expect(goToTerminal).toHaveBeenCalledExactlyOnceWith("t");
  });

  it("reads that again only while somebody can see it", async () => {
    claudeIs("working");
    const change = draw();
    await settle();
    recap.mockResolvedValue(told("Now the docs."));
    await settle(LOOK_AGAIN_MS);
    expect(region()).toHaveTextContent("Now the docs.");
    expect(recap).toHaveBeenCalledTimes(2);

    // Behind a terminal that is looked at.
    const shown = region();
    shown.style.visibility = "hidden";
    await settle(3 * LOOK_AGAIN_MS);
    expect(recap).toHaveBeenCalledTimes(2);
    shown.style.visibility = "";
    change({ compact: true });
    await settle(3 * LOOK_AGAIN_MS);
    expect(recap).toHaveBeenCalledTimes(2);
  });

  it("does not call one that says nothing about itself a finished one", async () => {
    claudeIs(null);
    draw({ onChangeStatus, onGiveAgain });
    await settle();
    expect(region()).toHaveTextContent("State unknown");
    expect(names()).toEqual(["Go to terminal", "Unlink"]);
  });

  it.each<[ProgramState, string]>([
    ["finished", "Finished"],
    ["idle", "Idle"],
  ])("offers what comes next when it is %s", async (state, label) => {
    claudeIs(state);
    const change = draw({ onGiveAgain });
    await settle();
    expect(region()).toHaveTextContent(label);
    expect(region()).toHaveTextContent("All tests are green.");
    // Nobody can change it from here yet.
    expect(names()).toEqual(["Go to terminal", "Unlink"]);
    change({ onGiveAgain, onChangeStatus });
    expect(names()).toEqual(["Go to terminal", "Change status", "Unlink"]);
    fireEvent.click(button("Change status"));
    expect(onChangeStatus).toHaveBeenCalledTimes(1);
  });

  it("shows what it asks, and leads to the answer", async () => {
    claudeIs("blocked", "Which bank?");
    draw({ onGiveAgain, onChangeStatus });
    await settle();
    expect(region()).toHaveTextContent("Waiting for your answer");
    expect(region()).toHaveTextContent("Which bank?");
    expect(look).not.toHaveBeenCalled();
    expect(names()).toEqual(["Answer", "Go to terminal", "Unlink"]);
    fireEvent.click(button("Answer"));
    expect(openQuestions).toHaveBeenCalledExactlyOnceWith("t");
  });

  it.each<[ClaudeAsks | null, RegExp]>([
    [
      {
        kind: "questions",
        call: "c",
        before: null,
        questions: [
          {
            question: "Which currency?",
            header: "Currency",
            multiSelect: false,
            options: [],
            hasPreview: false,
          },
        ],
      },
      /Which currency\?/,
    ],
    [
      { kind: "permission", tool: "Bash", detail: "make x", before: null },
      /Claude asks for permission: Bash/,
    ],
    [
      { kind: "permission", tool: null, detail: null, before: null },
      /Claude asks for permission to do something/,
    ],
    [{ kind: "dialog" }, /settings or selection window/],
    [{ kind: "text", text: "Shall I go on?" }, /Shall I go on\?/],
    [null, /Waiting for your answer/],
  ])("looks itself when nothing has said what it asks: %j", async (asks, text) => {
    look.mockResolvedValue(asking(asks));
    claudeIs("blocked");
    draw();
    await settle();
    expect(look).toHaveBeenCalledExactlyOnceWith("t");
    expect(region()).toHaveTextContent(text);
  });

  it("does not show what it asked before", async () => {
    look.mockResolvedValue(asking({ kind: "text", text: "Shall I go on?" }));
    claudeIs("blocked");
    draw();
    await settle();
    act(() => claudeIs("working"));
    await settle();
    expect(region()).not.toHaveTextContent("Shall I go on?");
    look.mockRejectedValue(new Error("no answer"));
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    act(() => claudeIs("blocked"));
    await settle();
    expect(region()).not.toHaveTextContent("Shall I go on?");
    expect(button("Answer")).toBeVisible();
  });

  it.each<[string, () => void, RegExp]>([
    ["only a shell runs", () => runs(null), /Claude is not running/],
    [
      "it was stopped",
      () => memory().remember("t", { stopped: true }),
      /Stopped/,
    ],
    [
      "it has ended",
      () => {
        runs(null);
        terminal().markExited("t", 0);
      },
      /Exited/,
    ],
    [
      "it has failed",
      () => {
        runs(null);
        terminal().markError("t", {
          code: "PTY",
          message: "no",
          recoverable: true,
        });
      },
      /Error/,
    ],
    ["Claude has failed", () => claudeIs("failed"), /Error/],
    ["nothing started since Terminus did", () => undefined, /Not started yet/],
  ])("offers to give it again when %s", async (_, end, label) => {
    end();
    draw({ onGiveAgain, onChangeStatus });
    await settle();
    expect(region()).toHaveTextContent(label);
    expect(names()).toEqual(["Go to terminal", "Give again", "Unlink"]);
    fireEvent.click(button("Give again"));
    expect(onGiveAgain).toHaveBeenCalledTimes(1);
  });

  it("does not offer that for an issue that cannot be given", async () => {
    draw();
    await settle();
    expect(names()).toEqual(["Go to terminal", "Unlink"]);
  });

  it("reads no conversation of a Claude that does not run", async () => {
    runs(null);
    draw({ onGiveAgain });
    await settle(2 * LOOK_AGAIN_MS);
    expect(recap).not.toHaveBeenCalled();
    // It can go on where it was.
    expect(region()).toHaveTextContent(/go on where it left off/);
    act(() => memory().remember("t", { claude: undefined }));
    expect(region()).not.toHaveTextContent(/go on where it left off/);
  });

  it("unlinks, and keeps the terminal with its session", async () => {
    claudeIs("working");
    draw();
    await settle();
    act(() => button("Unlink").focus());
    fireEvent.click(button("Unlink"));
    expect(memory().entries.t).toEqual({ title: "Refunds", ...known });
    expect(terminal().sessions.t?.status).toBe("running");
    // The button is about to go.
    expect(screen.getByRole("group", { name: "ABC-1" })).toHaveFocus();
  });

  it("is the same one hidden, moved, and with another conversation", async () => {
    claudeIs("working");
    draw();
    await settle();
    act(() => {
      place({ hidden: true }, "w2");
      memory().remember("t", {
        claude: "0b9d6a52-6c1e-4a53-9d0a-0f0c6f4f1a02",
        claudeTitle: "Another",
      });
    });
    await settle();
    expect(region()).toHaveTextContent("Refunds");
    expect(region()).toHaveTextContent("Working");
    expect(memory().entries.t?.jira).toEqual(link);
  });
});

describe("in a row or on a card", () => {
  const compact = () => screen.getByRole("button");

  it("has the name and the state of its terminal, and goes there", async () => {
    claudeIs("blocked", "Which bank?");
    draw({ compact: true });
    await settle();
    expect(compact()).toHaveAccessibleName(
      "Go to terminal: Refunds, Waiting for your answer",
    );
    expect(compact().querySelector("[data-shape]")).toHaveAttribute(
      "data-shape",
      "exclamation",
    );
    fireEvent.click(compact());
    expect(goToTerminal).toHaveBeenCalledExactlyOnceWith("t");
    // A list asks no Claude anything.
    expect(recap).not.toHaveBeenCalled();
    expect(look).not.toHaveBeenCalled();
  });

  it.each<[ProgramState, string]>([
    ["working", "working"],
    ["finished", "check"],
    ["failed", "cross"],
  ])("shows one that is %s", (state, shape) => {
    claudeIs(state);
    draw({ compact: true });
    expect(compact().querySelector("[data-shape]")).toHaveAttribute(
      "data-shape",
      shape,
    );
  });

  it("says that Claude does not run in what is only a shell", () => {
    runs(null);
    draw({ compact: true });
    expect(compact()).toHaveAccessibleName(
      "Go to terminal: Refunds, Claude is not running",
    );
  });

  it("uses the name that it has everywhere", () => {
    place({ titleOverride: "My refunds" });
    draw({ compact: true });
    expect(compact()).toHaveTextContent("My refunds");
    // Before it starts again, what it was called last.
    act(() => place({ titleOverride: null }));
    memory().remember("t", { title: "Claude · Refund flow" });
    act(() => place({ titleOverride: "" }));
    expect(compact()).toHaveTextContent("Claude · Refund flow");
  });
});
