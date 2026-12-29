import { act, cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  resetClaudeResumeForTests,
  setClaudeApi,
} from "@/features/claude/resume";
import { useSessionMemory } from "@/features/sessions/sessionMemory";
import { useSettingsStore } from "@/features/settings/settingsStore";
import { resetDefaultTerminalRuntimeRegistryForTests } from "@/features/terminal/runtime";
import {
  resetTerminalStoreForTests,
  useTerminalStore,
} from "@/features/terminal/terminalStore";
import type { ActivityLevel } from "@/features/terminal/activity";
import { useUiStore } from "@/features/ui/uiStore";
import { fakeClaudeApi } from "@/test/claudeApi";
import { SITE } from "@/test/jiraApi";
import { stubTerminal } from "@/test/terminalRuntime";
import { LinkButton } from "./LinkButton";
import { readFoundKeys, resetFoundKeysForTests } from "./useFoundKeys";

const CLAUDE = "0b9d6a52-6c1e-4a53-9d0a-0f0c6f4f1a01";
const OTHER_CLAUDE = "0b9d6a52-6c1e-4a53-9d0a-0f0c6f4f1a02";

const collectKeys = vi.fn<(codes: readonly string[]) => Shown>();
const countKeys = vi.fn<(id: string) => Promise<Record<string, number>>>();
type Shown = { key: string; lines: number }[];
let shown: Shown;

beforeEach(() => {
  shown = [];
  collectKeys.mockReset().mockImplementation(() => shown);
  countKeys.mockReset().mockResolvedValue({});
  setClaudeApi(fakeClaudeApi({ countKeys }));
  stubTerminal("t", vi.fn(), { collectKeys });
  const store = useTerminalStore.getState();
  store.ensureSession("t", "shop");
  store.markRunning("t");
  useSettingsStore.setState({
    jiraProjects: { site: SITE, codes: ["ABC", "XYZ"] },
  });
});
afterEach(() => {
  cleanup();
  resetDefaultTerminalRuntimeRegistryForTests();
  resetTerminalStoreForTests();
  resetClaudeResumeForTests();
  resetFoundKeysForTests();
  useSessionMemory.setState({ entries: {} });
  useSettingsStore.setState(useSettingsStore.getInitialState());
  useUiStore.setState(useUiStore.getInitialState());
});

const button = () => screen.queryByRole("button");
const turns = (activity: ActivityLevel) =>
  act(() =>
    useTerminalStore
      .getState()
      .applyActivity("t", { activity, unread: false, focused: true }),
  );
const show = async (title = "zsh", isShown = true) => {
  const at = (name: string, seen: boolean) => (
    <LinkButton sessionId="t" title={name} isShown={seen} />
  );
  const { rerender } = render(at(title, isShown));
  await act(async () => undefined);
  return (name: string, seen = true) =>
    act(async () => rerender(at(name, seen)));
};
const lines = (...keys: string[]): Shown =>
  keys.map((key) => ({ key, lines: 1 }));

describe("the button that links a terminal to an issue", () => {
  it("is there when the name of the terminal has the key", async () => {
    const rename = await show();
    expect(button()).toBeNull();
    await rename("feature/abc-123-login");
    expect(button()).toHaveAccessibleName("Link this terminal to ABC-123");
    expect(button()).toHaveTextContent("ABC-123?");
    await rename("zsh");
    expect(button()).toBeNull();
  });

  it("is there when the name of the Claude session has it", async () => {
    useSessionMemory.setState({
      entries: { t: { claude: CLAUDE, claudeTitle: "Refund of XYZ-4" } },
    });
    await show("Refunds");
    expect(button()).toHaveTextContent("XYZ-4?");
  });

  it("is there when the output has it, once no more comes", async () => {
    await show();
    collectKeys.mockClear();
    turns("active");
    shown = lines("ABC-7");
    turns("active");
    expect(collectKeys).not.toHaveBeenCalled();
    expect(button()).toBeNull();

    turns("quiet");
    expect(collectKeys).toHaveBeenCalledExactlyOnceWith(["ABC", "XYZ"]);
    expect(button()).toHaveTextContent("ABC-7?");
    // It does not go and come with every line.
    turns("active");
    expect(button()).toHaveTextContent("ABC-7?");
    shown = [];
    turns("quiet");
    expect(button()).toBeNull();
  });

  it("is there when only the conversation has it, which is not read all the time", async () => {
    countKeys
      .mockResolvedValueOnce({ "ABC-5": 3 })
      .mockResolvedValueOnce({ "XYZ-6": 1 });
    const claudeIs = (claude: string) =>
      act(async () => useSessionMemory.getState().remember("t", { claude }));
    await claudeIs(CLAUDE);
    const rename = await show();
    expect(button()).toHaveTextContent("ABC-5?");
    turns("active");
    turns("quiet");
    await rename("zsh 2");
    // Another place in the layout is another one of these.
    cleanup();
    await show();
    expect(button()).toHaveTextContent("ABC-5?");
    expect(countKeys).toHaveBeenCalledExactlyOnceWith(CLAUDE, ["ABC", "XYZ"]);

    await claudeIs(OTHER_CLAUDE);
    expect(countKeys).toHaveBeenCalledTimes(2);
    expect(button()).toHaveTextContent("XYZ-6?");
  });

  it("comes for what is said after the conversation has begun", async () => {
    const now = vi.spyOn(performance, "now").mockReturnValue(1_000_000);
    const quietAgainAfter = async (ms: number) => {
      now.mockReturnValue(performance.now() + ms);
      turns("active");
      turns("quiet");
      await act(async () => undefined);
    };
    useSessionMemory.setState({ entries: { t: { claude: CLAUDE } } });
    await show();
    expect(button()).toBeNull();
    countKeys.mockResolvedValue({ "ABC-5": 6 });
    await quietAgainAfter(59_000);
    expect(button()).toBeNull();
    await quietAgainAfter(1_000);
    expect(button()).toHaveTextContent("ABC-5?");
    // It is not in the output any more, or never was.
    await quietAgainAfter(1_000);
    expect(button()).toHaveTextContent("ABC-5?");
    expect(countKeys).toHaveBeenCalledTimes(2);
  });

  it("goes on without a conversation that cannot be read, and tries again", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    countKeys.mockRejectedValueOnce(new Error("no record"));
    useSessionMemory.setState({ entries: { t: { claude: CLAUDE } } });
    shown = lines("ABC-7");
    const see = await show();
    expect(button()).toHaveTextContent("ABC-7?");
    countKeys.mockResolvedValue({ "ABC-5": 1 });
    await see("zsh", false);
    await see("zsh", true);
    expect(button()).toHaveTextContent("ABC-5?");
  });

  it("does not take the answer about another conversation", async () => {
    let answer = (_said: Record<string, number>) => {};
    countKeys.mockImplementationOnce(
      () => new Promise((resolve) => (answer = resolve)),
    );
    useSessionMemory.setState({ entries: { t: { claude: CLAUDE } } });
    await show();
    await act(async () =>
      useSessionMemory.getState().remember("t", { claude: OTHER_CLAUDE }),
    );
    await act(async () => answer({ "ABC-5": 1 }));
    expect(button()).toBeNull();
  });

  it("is not there for a list of issues, as of commits", async () => {
    const many = ["ABC-1", "ABC-2", "ABC-3", "ABC-4", "ABC-5", "ABC-6"];
    shown = lines(...many);
    const rename = await show();
    expect(button()).toBeNull();
    await rename("ABC-2");
    expect(button()).toHaveTextContent("ABC-2?");
  });

  it("looks at nothing before a project of Jira is known", async () => {
    useSettingsStore.setState({ jiraProjects: null });
    useSessionMemory.setState({ entries: { t: { claude: CLAUDE } } });
    shown = lines("ABC-7");
    await show("ABC-1");
    expect(button()).toBeNull();
    expect(collectKeys).not.toHaveBeenCalled();
    expect(countKeys).not.toHaveBeenCalled();
    // As soon as the user has opened Jira.
    await act(async () =>
      useSettingsStore.setState({
        jiraProjects: { site: SITE, codes: ["ABC"] },
      }),
    );
    expect(button()).toHaveTextContent("ABC-1?");
    expect(collectKeys).toHaveBeenCalledOnce();
  });

  it("looks at nothing in a terminal that has an issue", async () => {
    const jira = { site: SITE, key: "ABC-1", title: "Refund twice" };
    useSessionMemory.setState({ entries: { t: { claude: CLAUDE, jira } } });
    await show("ABC-2");
    expect(button()).toBeNull();
    expect(collectKeys).not.toHaveBeenCalled();
    expect(countKeys).not.toHaveBeenCalled();
    // The user has taken it off.
    await act(async () =>
      useSessionMemory.getState().remember("t", { jira: undefined }),
    );
    expect(button()).toHaveTextContent("ABC-2?");
  });

  it("looks at nothing where nobody sees it", async () => {
    useSessionMemory.setState({ entries: { t: { claude: CLAUDE } } });
    const see = await show("zsh", false);
    turns("active");
    turns("quiet");
    expect(collectKeys).not.toHaveBeenCalled();
    expect(countKeys).not.toHaveBeenCalled();
    // Jira is in front of the terminals.
    act(() => useUiStore.setState({ jira: {} }));
    await see("zsh");
    expect(collectKeys).not.toHaveBeenCalled();
    shown = lines("ABC-7");
    act(() => useUiStore.setState({ jira: null }));
    expect(button()).toHaveTextContent("ABC-7?");
    expect(collectKeys).toHaveBeenCalledOnce();
  });

  it("opens the window, and leaves the keyboard where it is", async () => {
    const setLinking = vi.fn();
    useUiStore.setState({ setLinking });
    await show("ABC-1");
    const terminal = document.createElement("textarea");
    document.body.append(terminal);
    terminal.focus();
    await userEvent.click(button()!);
    expect(setLinking).toHaveBeenCalledExactlyOnceWith({
      sessionId: "t",
      key: "ABC-1",
    });
    expect(terminal).toHaveFocus();
    terminal.remove();
  });
});

describe("all keys of a terminal", () => {
  it("are read again each time, also those of the conversation", async () => {
    useSessionMemory.setState({
      entries: { t: { claude: CLAUDE, claudeTitle: "Refund of XYZ-4" } },
    });
    shown = lines("ABC-7");
    await expect(readFoundKeys("t")).resolves.toEqual({
      named: ["XYZ-4"],
      said: {},
      shown: lines("ABC-7"),
    });
    countKeys.mockResolvedValue({ "ABC-5": 1 });
    expect((await readFoundKeys("t")).said).toEqual({ "ABC-5": 1 });
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    countKeys.mockRejectedValue(new Error("no record"));
    expect(await readFoundKeys("t")).toMatchObject({
      named: ["XYZ-4"],
      said: {},
      shown: lines("ABC-7"),
    });
  });
});
