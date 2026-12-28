import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { useEffect, useRef } from "react";
import { toast } from "sonner";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useOverlays } from "@/components/ui/overlay-mark";
import type { passMessage as PassMessage } from "@/features/agents/pass";
import { GRACE_MS } from "@/features/agents/useMeantKeys";
import {
  resetClaudeResumeForTests,
  setClaudeApi,
} from "@/features/claude/resume";
import {
  resetEditorForTests,
  useEditorStore,
} from "@/features/editor/editorStore";
import { noteShownFile } from "@/features/editor/focusCode";
import {
  resetAttentionForTests,
  useAttentionStore,
} from "@/features/notifications/attention";
import { createTerminalLeaf } from "@/features/panes/model";
import { useProjectStore } from "@/features/projects/projectStore";
import {
  resetSessionMemoryForTests,
  useSessionMemory,
} from "@/features/sessions/sessionMemory";
import {
  resetTerminalStoreForTests,
  useTerminalStore,
} from "@/features/terminal/terminalStore";
import { useUiStore } from "@/features/ui/uiStore";
import { useWorkspaceStore } from "@/features/workspaces/workspaceStore";
import type { ClaudeApi, ClaudeQuote, ClaudeSearch } from "@/lib/tauri/claude";
import * as detection from "@/platform/detection";
import { TerminalFinder } from "./TerminalFinder";

const passMessage = vi.hoisted(() => vi.fn<typeof PassMessage>());
vi.mock("@/features/agents/pass", () => ({ passMessage }));
const openTerminal = vi.hoisted(() => vi.fn(async (_id: string) => undefined));
vi.mock("@/features/notifications/openTerminal", () => ({ openTerminal }));

const findTerminals = vi.fn<ClaudeApi["findTerminals"]>();
const cancelSearch = vi.fn<ClaudeApi["cancelSearch"]>();
const findMentions = vi.fn<ClaudeApi["findMentions"]>();
const findText = vi.fn<ClaudeApi["findText"]>();
const look = vi.fn<ClaudeApi["look"]>();
const found = (
  matches: [id: string, why: string | null][],
  reply: string | null = null,
  isAnswer = false,
  tell: string | null = null,
  isOwn = true,
): ClaudeSearch => ({
  state: "found",
  matches: matches.map(([id, why]) => ({ id, why })),
  reply,
  isAnswer,
  tell: tell === null ? null : { text: tell, isOwn },
});
const ui = () => useUiStore.getState();

beforeEach(() => {
  openTerminal.mockClear().mockResolvedValue(undefined);
  passMessage.mockReset().mockResolvedValue("done");
  findTerminals.mockReset();
  cancelSearch.mockReset().mockResolvedValue(undefined);
  findMentions.mockReset().mockResolvedValue({});
  findText.mockReset().mockResolvedValue({});
  look.mockReset().mockImplementation(async (id) => ({
    claude: `s-${id}`,
    process: `p-${id}`,
    state: "idle",
    since: 1,
    asks: null,
    typed: 0,
    canType: true,
  }));
  resetAttentionForTests();
  resetSessionMemoryForTests();
  const api: Partial<ClaudeApi> = {
    findTerminals,
    cancelSearch,
    findMentions,
    findText,
    look,
  };
  setClaudeApi(api as ClaudeApi);
  useProjectStore.setState({
    activeProjectId: "shop",
    projects: [
      {
        id: "shop",
        displayName: "Shop",
        canonicalPath: "/shop",
        color: "#fff",
        createdAt: 0,
        updatedAt: 0,
        lastActiveWorkspaceId: null,
      },
    ],
  });
  useWorkspaceStore.setState({
    activeWorkspaceId: "w-a",
    workspaces: ["a", "b", "c"].map((id, position) => ({
      id: `w-${id}`,
      projectId: "shop",
      name: `${id} area`,
      rootJson: JSON.stringify(
        createTerminalLeaf(id, { titleOverride: `${id} terminal` }),
      ),
      activePaneId: id,
      position,
      createdAt: 0,
      updatedAt: 0,
      initialized: true,
    })),
  });
  useUiStore.setState({ finderOpen: true, previewed: null });
});
afterEach(() => {
  cleanup();
  resetClaudeResumeForTests();
  useUiStore.setState({ finderOpen: false, previewed: null });
  vi.restoreAllMocks();
});

const type = (text: string) =>
  fireEvent.change(screen.getByRole("combobox"), { target: { value: text } });
const press = (key: string, more = {}) =>
  fireEvent.keyDown(screen.getByRole("combobox"), { key, ...more });
const ask = (text: string) => {
  render(<TerminalFinder />);
  type(text);
  press("Enter");
};
const pointAt = (element: Element, moved: number) => {
  const event = new MouseEvent("mousemove", { bubbles: true });
  Object.defineProperty(event, "movementX", { value: moved });
  fireEvent(element, event);
};
const names = () =>
  screen.queryAllByRole("option").map((option) => option.textContent);

it("goes to the one terminal that Claude finds", async () => {
  findTerminals.mockResolvedValue(found([["b", "VPN"]]));
  ask("  the vpn work ");
  await waitFor(() =>
    expect(openTerminal).toHaveBeenCalledExactlyOnceWith("b"),
  );
  expect(ui().finderOpen).toBe(false);
  expect(findTerminals).toHaveBeenCalledExactlyOnceWith(
    expect.any(Number),
    "the vpn work",
    [],
    ["work", "the", "vpn"],
    [
      expect.objectContaining({ id: "a", current: true }),
      expect.objectContaining({ id: "b", title: "b terminal" }),
      expect.objectContaining({ id: "c", workspace: "c area" }),
    ],
  );
});

it("says so when the user is there already", async () => {
  const info = vi.spyOn(toast, "info");
  findTerminals.mockResolvedValue(found([["a", null]]));
  ask("this one");
  await waitFor(() => expect(openTerminal).toHaveBeenCalledWith("a"));
  expect(info).toHaveBeenCalledWith("You are already in this terminal: a terminal");
});

it("does not say so when that terminal is behind Jira", async () => {
  const info = vi.spyOn(toast, "info").mockClear();
  useUiStore.setState({ jira: {} });
  findTerminals.mockResolvedValue(found([["a", null]]));
  ask("this one");
  await waitFor(() => expect(openTerminal).toHaveBeenCalledWith("a"));
  expect(info).not.toHaveBeenCalled();
  useUiStore.setState({ jira: null });
});

it("lets the user look at several before one is chosen", async () => {
  findTerminals.mockResolvedValue(
    found([["c", "the server"], ["b", "the client"], ["gone", "x"]], "Two fit."),
  );
  ask("vpn");
  await waitFor(() => expect(names()).toHaveLength(2));
  expect(names()).toEqual([
    "c terminalShop › c areathe server",
    "b terminalShop › b areathe client",
  ]);
  expect(screen.getByText("Two fit.")).toBeInTheDocument();
  // The best one is on screen without a key.
  await waitFor(() => expect(ui().previewed).toBe("c"));
  press("ArrowDown");
  expect(screen.getAllByRole("option")[1]).toHaveAttribute("aria-selected", "true");
  await waitFor(() => expect(ui().previewed).toBe("b"));
  press("ArrowDown");
  pointAt(screen.getAllByRole("option")[0]!, 3);
  await waitFor(() => expect(ui().previewed).toBe("c"));
  expect(openTerminal).not.toHaveBeenCalled();
  expect(useWorkspaceStore.getState().activeWorkspaceId).toBe("w-a");

  let opened = () => {};
  openTerminal.mockReturnValue(
    new Promise((resolve) => (opened = () => resolve(undefined))),
  );
  press("Enter");
  expect(openTerminal).toHaveBeenCalledExactlyOnceWith("c");
  expect(ui().finderOpen).toBe(false);
  // It stays on screen until it is really open.
  expect(ui().previewed).toBe("c");
  opened();
  await waitFor(() => expect(ui().previewed).toBeNull());
  expect(findTerminals).toHaveBeenCalledTimes(1);
});

it("does not take a resting mouse for a choice", async () => {
  findTerminals.mockResolvedValue(found([["c", null], ["b", null]]));
  ask("vpn");
  await waitFor(() => expect(names()).toHaveLength(2));
  const row = screen.getAllByRole("option")[1]!;
  pointAt(row, 0);
  expect(row).toHaveAttribute("aria-selected", "false");
  fireEvent.click(row);
  expect(openTerminal).toHaveBeenCalledExactlyOnceWith("b");
});

it("draws only the terminal at which the user stops", async () => {
  findTerminals.mockResolvedValue(found([["a", null], ["b", null], ["c", null]]));
  ask("vpn");
  await waitFor(() => expect(ui().previewed).toBe("a"));
  const seen: (string | null)[] = [];
  const stop = useUiStore.subscribe(({ previewed }) => seen.push(previewed));
  press("ArrowDown");
  press("ArrowDown");
  await waitFor(() => expect(ui().previewed).toBe("c"));
  stop();
  expect(seen).toEqual(["c"]);
});

it("brings back what was there when the user leaves or writes again", async () => {
  findTerminals.mockResolvedValue(found([["b", null], ["c", null]]));
  ask("vpn");
  await waitFor(() => expect(ui().previewed).toBe("b"));
  type("vpn server");
  expect(ui().previewed).toBeNull();
  expect(names()).toEqual([]);
  press("Enter");
  await waitFor(() => expect(ui().previewed).toBe("b"));
  fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
  expect(ui()).toMatchObject({ previewed: null, finderOpen: false });
  expect(openTerminal).not.toHaveBeenCalled();
});

/** Keeps what was closed there, as while it fades out. */
function fadeOut(): void {
  const styles = window.getComputedStyle.bind(window);
  vi.spyOn(window, "getComputedStyle").mockImplementation((element, pseudo) => {
    const style = styles(element, pseudo);
    return Object.defineProperty(style, "animationName", {
      get: () => element.getAttribute("data-state") ?? "none",
    });
  });
}

it.each(["code", "an area without a file", "somewhere else"])(
  "leaves the keyboard to who had it before: %s",
  async (place) => {
    useUiStore.setState({ finderOpen: false });
    useOverlays.setState({ from: null });
    /** Like a real one, which takes the keyboard when the finder closes. */
    function Terminal() {
      const isFree = useUiStore((s) => !s.finderOpen);
      const field = useRef<HTMLTextAreaElement>(null);
      useEffect(() => {
        if (isFree) field.current?.focus();
      }, [isFree]);
      return <textarea ref={field} aria-label="terminal" />;
    }
    render(
      <>
        <Terminal />
        <section data-editor aria-label="area" tabIndex={-1}>
          <div data-editor-code>
            <textarea aria-label="code" />
          </div>
        </section>
        <button type="button">somewhere else</button>
        <TerminalFinder />
      </>,
    );
    const code = screen.getByRole("textbox", { name: "code" });
    const forget = noteShownFile({ tabId: "tab", focus: () => code.focus() });
    const area = screen.getByRole("region", { name: "area" });
    const isEmpty = place === "an area without a file";
    useEditorStore.setState({
      isOpen: true,
      selected: { shop: isEmpty ? null : "tab" },
    });
    const before =
      place === "code" ? code : isEmpty ? area : screen.getByRole("button");
    before.focus();
    act(() => useUiStore.setState({ finderOpen: true }));
    press("Escape");
    expect(ui().finderOpen).toBe(false);
    await act(async () => {
      await new Promise((done) => setTimeout(done, 20));
    });
    const terminal = screen.getByRole("textbox", { name: "terminal" });
    expect(place === "somewhere else" ? terminal : before).toHaveFocus();
    forget();
    resetEditorForTests();
  },
);

it("shows nothing more once it was closed, however quickly", async () => {
  findTerminals.mockResolvedValue(found([["b", null], ["c", null]]));
  fadeOut();
  for (const key of ["Enter", "Escape"]) {
    act(() => useUiStore.setState({ finderOpen: true }));
    ask("vpn");
    await waitFor(() => expect(ui().previewed).toBe("b"));
    press("ArrowDown");
    press(key);
    expect(names()).toHaveLength(2);
    // As with the second click of a double click.
    fireEvent.click(screen.getAllByRole("option")[0]!);
    await act(() => new Promise((resolve) => setTimeout(resolve, 150)));
    expect(ui()).toMatchObject({ previewed: null, finderOpen: false });
    cleanup();
  }
  expect(openTerminal).toHaveBeenCalledExactlyOnceWith("c");
});

it("goes nowhere when the answer comes right after the user left", async () => {
  fadeOut();
  let answer = (_: ClaudeSearch) => {};
  findTerminals.mockReturnValue(new Promise((resolve) => (answer = resolve)));
  ask("vpn");
  await waitFor(() => expect(findTerminals).toHaveBeenCalled());
  press("Escape");
  expect(screen.getByRole("combobox")).toBeInTheDocument();
  await act(async () => answer(found([["b", null]])));
  expect(openTerminal).not.toHaveBeenCalled();
  expect(cancelSearch).toHaveBeenCalledTimes(1);
  expect(ui()).toMatchObject({ previewed: null, finderOpen: false });
});

it("lists nothing when there is only one to go to", async () => {
  fadeOut();
  findTerminals.mockResolvedValue(found([["b", null]]));
  ask("vpn");
  await waitFor(() => expect(openTerminal).toHaveBeenCalledWith("b"));
  expect(screen.getByRole("combobox")).toBeInTheDocument();
  expect(names()).toEqual([]);
  expect(screen.queryByText("Claude found no terminal that fits.")).toBeNull();
});

it("gives the keyboard only to the terminal that was chosen", async () => {
  findTerminals.mockResolvedValue(found([["b", null], ["c", null]]));
  openTerminal.mockReturnValue(new Promise(() => undefined));
  ask("vpn");
  await waitFor(() => expect(ui().previewed).toBe("b"));
  const seen: unknown[] = [];
  const stop = useUiStore.subscribe(({ finderOpen, previewed }) =>
    seen.push([finderOpen, previewed]),
  );
  // Quicker than the look at it.
  press("ArrowDown");
  press("Enter");
  stop();
  expect(seen).toEqual([[true, "c"], [false, "c"]]);

  // Enter is still down, and the terminal may ask something.
  const typed = vi.fn();
  document.body.addEventListener("keydown", typed);
  fireEvent.keyDown(document.body, { key: "Enter", repeat: true });
  fireEvent.keyUp(document.body, { key: "ArrowDown" });
  fireEvent.keyDown(document.body, { key: "Enter", repeat: true });
  expect(typed).not.toHaveBeenCalled();
  fireEvent.keyUp(document.body, { key: "Enter" });
  fireEvent.keyDown(document.body, { key: "Enter" });
  fireEvent.keyDown(document.body, { key: "Enter", repeat: true });
  expect(typed).toHaveBeenCalledTimes(2);
  document.body.removeEventListener("keydown", typed);
});

it("leaves the newest choice on screen, whichever is done first", async () => {
  findTerminals.mockResolvedValueOnce(found([["b", null]]));
  findTerminals.mockResolvedValueOnce(found([["c", null]]));
  const done: (() => void)[] = [];
  openTerminal.mockImplementation(
    () => new Promise((resolve) => done.push(() => resolve(undefined))),
  );
  ask("first");
  await waitFor(() => expect(ui()).toMatchObject({ finderOpen: false, previewed: "b" }));
  act(() => useUiStore.setState({ finderOpen: true }));
  type("second");
  press("Enter");
  await waitFor(() => expect(ui()).toMatchObject({ finderOpen: false, previewed: "c" }));
  await act(async () => done[0]!());
  expect(ui().previewed).toBe("c");
  await act(async () => done[1]!());
  expect(ui().previewed).toBeNull();
});

it("keeps its list when an older question ends late", async () => {
  let endFirst = (_: ClaudeSearch) => {};
  findTerminals.mockReturnValueOnce(new Promise((resolve) => (endFirst = resolve)));
  findTerminals.mockResolvedValueOnce(found([["b", null], ["c", null]]));
  ask("first");
  await waitFor(() => expect(findTerminals).toHaveBeenCalledTimes(1));
  type("second");
  press("Enter");
  await waitFor(() => expect(names()).toHaveLength(2));
  press("ArrowDown");
  await act(async () => endFirst({ state: "cancelled" }));
  expect(names()).toHaveLength(2);
  expect(screen.getAllByRole("option")[1]).toHaveAttribute("aria-selected", "true");
});

it("keeps to what is still open while the list stands", async () => {
  findTerminals.mockResolvedValue(found([["a", null], ["b", null], ["c", null]]));
  ask("vpn");
  await waitFor(() => expect(ui().previewed).toBe("a"));
  press("ArrowDown");
  await waitFor(() => expect(ui().previewed).toBe("b"));
  const close = (id: string) =>
    act(() =>
      useWorkspaceStore.setState(({ workspaces }) => ({
        workspaces: workspaces.filter((ws) => ws.id !== `w-${id}`),
      })),
    );
  close("a");
  expect(screen.getAllByRole("option")[0]).toHaveAttribute("aria-selected", "true");
  expect(ui().previewed).toBe("b");
  close("b");
  await waitFor(() => expect(ui().previewed).toBe("c"));
  press("Enter");
  expect(openTerminal).toHaveBeenCalledExactlyOnceWith("c");
});

it("leaves what an input method does to it, and keeps the keyboard", () => {
  findTerminals.mockReturnValue(new Promise(() => undefined));
  render(<TerminalFinder />);
  type("ターミナル");
  press("Enter", { keyCode: 229 });
  press("Escape", { keyCode: 229 });
  expect(findTerminals).not.toHaveBeenCalled();
  expect(ui().finderOpen).toBe(true);
  // A click beside the field would take the keys away from it.
  expect(fireEvent.mouseDown(screen.getByText("esc"))).toBe(false);
  expect(fireEvent.mouseDown(screen.getByRole("combobox"))).toBe(true);
});

it("says why there is no terminal to go to", async () => {
  findTerminals.mockResolvedValueOnce(found([], "No terminal has to do with it."));
  ask("vpn");
  expect(await screen.findByText("No terminal has to do with it.")).toBeVisible();
  for (const [answer, text] of [
    [found([]), "Claude found no terminal that fits."],
    [{ state: "timedOut" }, /did not answer in time/],
    [{ state: "noClaude" }, "The claude command was not found."],
    [{ state: "outdated", program: "/old/claude" }, /too old: \/old\/claude/],
    [{ state: "failed", said: "No login" }, "Claude gave no answer. No login"],
  ] as [ClaudeSearch, string | RegExp][]) {
    findTerminals.mockResolvedValueOnce(answer);
    press("Enter");
    expect(await screen.findByText(text)).toBeVisible();
  }
  expect(ui().finderOpen).toBe(true);
});

it("asks once, and only when something is written", async () => {
  findTerminals.mockReturnValue(new Promise(() => undefined));
  ask("   ");
  expect(findTerminals).not.toHaveBeenCalled();
  type("vpn");
  // The keys that opened it are still held down.
  press("Enter", { repeat: true });
  press("Enter");
  press("Enter");
  expect(await screen.findByText("Claude looks through 3 terminals…")).toBeVisible();
  await waitFor(() => expect(findTerminals).toHaveBeenCalledTimes(1));
  fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
  await waitFor(() =>
    expect(cancelSearch).toHaveBeenCalledExactlyOnceWith(
      findTerminals.mock.calls[0]![0],
    ),
  );
  expect(ui().finderOpen).toBe(false);
});

describe("the name of some work", () => {
  // The clock of the page can be some seconds behind.
  const ago = (minutes: number) => Date.now() - (minutes + 0.5) * 60_000;
  const quote = (text: string, minutes: number, fromUser = false): ClaudeQuote => ({
    text,
    fromUser,
    at: ago(minutes),
  });
  const claudeIn = (...ids: string[]) =>
    useSessionMemory.setState({
      entries: Object.fromEntries(ids.map((id) => [id, { claude: `s-${id}` }])),
    });

  it("shows where it is and how it goes, and asks nobody", async () => {
    claudeIn("a", "b", "c");
    findMentions.mockResolvedValue({
      "s-a": { asked: quote("fix ABC-123", 90, true), told: null, last: quote("Tests pass", 50) },
      "s-c": { asked: quote("merge ABC-123", 20, true), told: quote("ABC-123 is merged", 5), last: null },
    });
    useAttentionStore.setState({
      waiting: { c: "blocked" },
      since: { c: ago(4) },
      programs: { c: { state: "blocked", message: "Deploy it?", since: ago(4) } },
    });
    render(<TerminalFinder />);
    type("abc-123 ne durumda?");
    await waitFor(() => expect(names()).toHaveLength(2));
    expect(findMentions).toHaveBeenCalledExactlyOnceWith(
      expect.any(Number),
      ["s-a", "s-b", "s-c"],
      "abc-123",
    );
    expect(names()[0]).toContain("Waiting for your answer· 4 min· Deploy it?");
    expect(names()[0]).toContain("Claude, 5 min. ago:ABC-123 is merged");
    expect(names()[1]).toContain("Claude, 50 min. ago:Tests pass");
    expect(findTerminals).not.toHaveBeenCalled();
    // Nothing is chosen yet, so nothing changes on screen either.
    expect(screen.queryByRole("option", { selected: true })).toBeNull();
    expect(ui().previewed).toBeNull();

    press("ArrowDown");
    await waitFor(() => expect(ui().previewed).toBe("c"));
    press("ArrowUp");
    await waitFor(() => expect(ui().previewed).toBeNull());
    press("ArrowDown");
    press("Enter");
    expect(openTerminal).toHaveBeenCalledExactlyOnceWith("c");
    expect(findTerminals).not.toHaveBeenCalled();
  });

  it("asks Claude with Enter and shows the answer without going away", async () => {
    claudeIn("b");
    findMentions.mockResolvedValue({
      "s-b": { asked: null, told: quote("ABC-123 is merged", 5), last: null },
    });
    findTerminals.mockResolvedValueOnce(
      found([["b", "merged it"]], "It is merged.", true),
    );
    render(<TerminalFinder />);
    type("how is ABC-123 going?");
    await waitFor(() => expect(names()).toHaveLength(1));
    press("Enter");
    expect(await screen.findByTestId("finder-answer")).toHaveTextContent(
      "It is merged.",
    );
    expect(openTerminal).not.toHaveBeenCalled();
    expect(names()).toEqual([expect.stringContaining("merged it")]);
    await waitFor(() => expect(ui().previewed).toBe("b"));

    // The answer stays in sight, and Claude knows what "it" is.
    type("who reviewed it?");
    expect(screen.getByTestId("finder-answer")).toBeVisible();
    findTerminals.mockResolvedValueOnce(found([], "Nobody yet.", true));
    press("Enter");
    expect(await screen.findByText("Nobody yet.")).toBeVisible();
    expect(findTerminals.mock.calls.map(([, , before]) => before)).toEqual([
      [],
      [{ request: "how is ABC-123 going?", reply: "It is merged." }],
    ]);
    expect(openTerminal).not.toHaveBeenCalled();

    press("Escape");
    act(() => useUiStore.setState({ finderOpen: true }));
    findTerminals.mockResolvedValueOnce(found([]));
    type("and now?");
    press("Enter");
    await waitFor(() => expect(findTerminals).toHaveBeenCalledTimes(3));
    expect(findTerminals.mock.calls[2]![2]).toEqual([]);
  });

  it("lets the user choose while Claude still thinks", async () => {
    claudeIn("b", "c");
    findMentions.mockResolvedValue({
      "s-b": { asked: quote("ABC-123", 9, true), told: null, last: null },
      "s-c": { asked: quote("ABC-123", 20, true), told: null, last: null },
    });
    let answer: (found: ClaudeSearch) => void = () => undefined;
    findTerminals.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    render(<TerminalFinder />);
    type("ABC-123?");
    await waitFor(() => expect(names()).toHaveLength(2));
    expect(screen.getByText(/nothing was sent/)).toBeVisible();
    press("Enter");
    await waitFor(() => expect(findTerminals).toHaveBeenCalled());
    // A mouse that is only in the way ends nothing.
    pointAt(screen.getAllByRole("option")[0]!, 4);
    expect(cancelSearch).not.toHaveBeenCalled();
    expect(screen.queryByRole("option", { selected: true })).toBeNull();

    press("ArrowDown");
    press("ArrowDown");
    expect(cancelSearch).toHaveBeenCalledTimes(1);
    expect(screen.queryByText(/nothing was sent/)).toBeNull();
    expect(screen.getByText(/already tried to ask Claude/)).toBeVisible();
    type("ABC-123? ");
    expect(await screen.findByText(/already tried to ask Claude/)).toBeVisible();
    press("ArrowDown");
    press("ArrowDown");
    await waitFor(() => expect(ui().previewed).toBe("c"));
    await act(async () => answer(found([["a", null]])));
    expect(openTerminal).not.toHaveBeenCalled();
    press("Enter");
    expect(openTerminal).toHaveBeenCalledExactlyOnceWith("c");
  });

  it("chooses nothing for a mouse that only passed over the list", async () => {
    claudeIn("b");
    findMentions.mockResolvedValue({
      "s-b": { asked: quote("ABC-123", 9, true), told: null, last: null },
    });
    findTerminals.mockResolvedValue(found([], "I do not know.", true));
    render(<TerminalFinder />);
    type("how is ABC-123 going?");
    await waitFor(() => expect(names()).toHaveLength(1));
    pointAt(screen.getByRole("option"), 4);
    expect(screen.getByRole("option", { selected: true })).toBeVisible();
    fireEvent.mouseLeave(screen.getByRole("listbox"));
    expect(screen.queryByRole("option", { selected: true })).toBeNull();
    press("Enter");
    expect(await screen.findByText("I do not know.")).toBeVisible();
    expect(openTerminal).not.toHaveBeenCalled();

    // What was found without Claude still stands.
    expect(names()).toHaveLength(1);
    press("ArrowDown");
    press("Enter");
    expect(openTerminal).toHaveBeenCalledExactlyOnceWith("b");
  });

  it("goes to the terminal that an answer is about", async () => {
    findTerminals.mockResolvedValue(found([["b", null]], "It is merged.", true));
    ask("how does it go?");
    await screen.findByTestId("finder-answer");
    press("Enter");
    expect(openTerminal).toHaveBeenCalledExactlyOnceWith("b");
    expect(findTerminals).toHaveBeenCalledTimes(1);
  });

  it("says when no terminal knows it", async () => {
    render(<TerminalFinder />);
    type("ABC-999");
    expect(
      await screen.findByText("No open terminal mentions “ABC-999”. Enter asks Claude."),
    ).toBeVisible();
    expect(names()).toEqual([]);
  });
});

describe("a sentence for an agent", () => {
  const tell = (ids: string[], message = "Write the tests too.") =>
    found(ids.map((id) => [id, null]), "The refund agent.", false, message);
  const sentence = () => screen.getByRole("textbox", { name: /passed on/ });
  const enter = (element: Element = document.activeElement!, more = {}) =>
    fireEvent.keyDown(element, { key: "Enter", ...more });
  const now = Date.now.bind(Date);
  let ahead = 0;
  /** The keys of the user come late enough, without a test waiting for it. */
  const wait = () => (ahead += GRACE_MS);

  beforeEach(() => {
    vi.spyOn(Date, "now").mockImplementation(() => now() + ahead);
    useSessionMemory.setState({
      entries: { a: { claude: "s-a" }, b: { claude: "s-b" } },
    });
    resetTerminalStoreForTests();
    const store = useTerminalStore.getState();
    for (const id of ["a", "b", "c"]) {
      store.ensureSession(id, "p1");
      store.setForegroundProcessTitle(id, "Claude Code");
    }
  });

  it("goes nowhere before the user has seen it", async () => {
    const success = vi.spyOn(toast, "success");
    findTerminals.mockResolvedValue(tell(["b"]));
    ask("tell the refund agent to write the tests too");
    await waitFor(() => expect(sentence()).toHaveFocus());
    expect(sentence()).toHaveValue("Write the tests too.");
    expect(names()).toEqual(["b terminalState unknownShop › b area"]);
    expect(openTerminal).not.toHaveBeenCalled();
    // The user can still be pressing it for the question.
    enter();
    wait();
    enter(undefined, { repeat: true });
    enter(undefined, { shiftKey: true });
    enter(undefined, { keyCode: 229 });
    expect(passMessage).not.toHaveBeenCalled();

    fireEvent.change(sentence(), { target: { value: "Write them.\nAll." } });
    enter();
    enter();
    await waitFor(() => expect(ui().finderOpen).toBe(false));
    expect(passMessage).toHaveBeenCalledExactlyOnceWith("b", "Write them.\nAll.", {
      claude: "s-b",
      process: "p-b",
      since: null,
    });
    expect(success).toHaveBeenCalledWith("Passed on: b terminal");
    expect(openTerminal).not.toHaveBeenCalled();
    expect(ui().previewed).toBeNull();
  });

  it("asks who is meant when it can be several", async () => {
    findTerminals.mockResolvedValue(tell(["b", "a"]));
    ask("tell it to stop");
    await waitFor(() => expect(names()).toHaveLength(2));
    wait();
    expect(screen.getByText("It can be more than one agent; pick one.")).toBeVisible();
    expect(screen.queryByRole("option", { selected: true })).toBeNull();
    enter();
    expect(passMessage).not.toHaveBeenCalled();
    fireEvent.keyDown(document.activeElement!, { key: "ArrowDown" });
    fireEvent.keyDown(document.activeElement!, { key: "ArrowDown" });
    enter();
    await waitFor(() => expect(ui().finderOpen).toBe(false));
    expect(passMessage.mock.calls[0]![0]).toBe("a");
    expect(passMessage.mock.calls[0]![2].claude).toBe("s-a");
  });

  it("says why it did not go, and keeps it", async () => {
    findTerminals.mockResolvedValue(tell(["b"]));
    ask("tell b");
    await waitFor(() => expect(sentence()).toBeVisible());
    wait();
    passMessage.mockResolvedValueOnce("unfinished");
    enter();
    expect(await screen.findByText(/You have begun to write something/)).toBeVisible();
    expect(sentence()).toHaveValue("Write the tests too.");
    // What is there in part must not get another one after it.
    wait();
    passMessage.mockResolvedValueOnce("half");
    enter();
    expect(await screen.findByText(/Writing began in the terminal/)).toBeVisible();
    expect(screen.queryByRole("button", { name: "Pass on" })).toBeNull();
    // Meant to send it once more; in the terminal it could do anything.
    enter();
    expect(openTerminal).not.toHaveBeenCalled();
    wait();
    enter();
    expect(openTerminal).toHaveBeenCalledExactlyOnceWith("b");
    expect(passMessage).toHaveBeenCalledTimes(2);
    expect(ui().finderOpen).toBe(false);
  });

  it("does not go to a terminal without a session", async () => {
    findTerminals.mockResolvedValue(tell(["c"]));
    ask("tell c");
    await waitFor(() => expect(sentence()).toBeVisible());
    const text = "Nothing can be written to this terminal from here.";
    expect(screen.getByText(text)).toBeVisible();
    wait();
    enter();
    expect(screen.getByRole("button", { name: "Pass on" })).toBeDisabled();
    expect(passMessage).not.toHaveBeenCalled();
  });

  it("does not go where another Claude is by now, or nothing can be typed", async () => {
    const usual = look.getMockImplementation()!;
    for (const more of [{ claude: "s-new" }, { canType: false }]) {
      look.mockImplementation(async (id) => ({ ...(await usual(id))!, ...more }));
      findTerminals.mockResolvedValue(tell(["b"]));
      act(() => ui().setFinderOpen(true));
      ask("tell b");
      await waitFor(() => expect(sentence()).toBeVisible());
      expect(screen.getByRole("button", { name: "Pass on" })).toBeDisabled();
      wait();
      enter();
      expect(passMessage).not.toHaveBeenCalled();
      cleanup();
    }
  });

  it("says when the words are not the user's own", async () => {
    findTerminals.mockResolvedValue(
      found([["b", null]], null, false, "Write the tests.", false),
    );
    ask("have b write the tests");
    const field = await screen.findByRole("textbox", { name: /Claude's words/ });
    expect(field).toHaveValue("Write the tests.");
  });

  it("shows what tells several from each other, and the one that is picked", async () => {
    findTerminals.mockResolvedValue(
      found(
        [
          ["b", "writes the refunds"],
          ["a", "reviews the refunds"],
        ],
        null,
        false,
        "Stop.",
      ),
    );
    ask("tell the refund agent to stop");
    await waitFor(() => expect(names()).toHaveLength(2));
    expect(screen.getByText("writes the refunds")).toBeVisible();
    expect(screen.getByText("reviews the refunds")).toBeVisible();
    expect(ui().previewed).toBeNull();
    fireEvent.keyDown(document.activeElement!, { key: "ArrowDown" });
    await waitFor(() => expect(ui().previewed).toBe("b"));
    fireEvent.click(screen.getAllByRole("option")[1]!);
    await waitFor(() => expect(ui().previewed).toBe("a"));
    expect(sentence()).toHaveAccessibleDescription(/a terminal/);
  });

  it("does not turn to another agent by itself", async () => {
    findTerminals.mockResolvedValue(tell(["b", "a"]));
    ask("tell it to stop");
    await waitFor(() => expect(names()).toHaveLength(2));
    wait();
    fireEvent.keyDown(document.activeElement!, { key: "ArrowDown" });
    act(() =>
      useWorkspaceStore.setState(({ workspaces }) => ({
        workspaces: workspaces.filter(({ id }) => id !== "w-b"),
      })),
    );
    await waitFor(() => expect(names()).toHaveLength(1));
    enter(sentence());
    expect(passMessage).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("option"));
    enter(sentence());
    await waitFor(() => expect(passMessage).toHaveBeenCalledTimes(1));
    expect(passMessage.mock.calls[0]![0]).toBe("a");
  });

  it("stays with the agent that it is on its way to", async () => {
    findTerminals.mockResolvedValue(tell(["b", "a"]));
    let end = (_: "half") => {};
    passMessage.mockReturnValue(new Promise((resolve) => (end = resolve)));
    ask("tell it to stop");
    await waitFor(() => expect(names()).toHaveLength(2));
    wait();
    const list = document.activeElement!;
    fireEvent.keyDown(list, { key: "ArrowDown" });
    enter(list);
    fireEvent.keyDown(list, { key: "ArrowDown" });
    await act(async () => end("half"));
    wait();
    enter(list);
    expect(openTerminal).toHaveBeenCalledExactlyOnceWith("b");
  });

  it("sends nothing once the user has left", async () => {
    findTerminals.mockResolvedValue(tell(["b"]));
    ask("tell b");
    await waitFor(() => expect(sentence()).toBeVisible());
    wait();
    const field = sentence();
    act(() => {
      useUiStore.setState({ finderOpen: false });
      enter(field);
    });
    expect(passMessage).not.toHaveBeenCalled();
  });

  it("does not offer it where it does not work yet", () => {
    vi.spyOn(detection, "detectDesktopPlatform").mockReturnValue("windows");
    render(<TerminalFinder />);
    act(() => ui().setFinderOpen(true));
    const field = screen.getByRole("combobox", { name: "Find a terminal or ask" });
    expect(field).toHaveAttribute("placeholder", expect.not.stringMatching(/tell/));
  });

  it("tells how it went also when the user has left", async () => {
    const error = vi.spyOn(toast, "error");
    let end = (_: "changed") => {};
    passMessage.mockReturnValue(new Promise((resolve) => (end = resolve)));
    findTerminals.mockResolvedValue(tell(["b"]));
    ask("tell b");
    await waitFor(() => expect(sentence()).toBeVisible());
    wait();
    enter();
    fireEvent.keyDown(sentence(), { key: "Escape" });
    act(() => useUiStore.setState({ finderOpen: true }));
    await act(async () => end("changed"));
    expect(error).toHaveBeenCalledWith(
      "Not passed on: b terminal",
      expect.objectContaining({
        description: "Something changed in that terminal; nothing was written.",
      }),
    );
    // Another request has begun, which has nothing to do with it.
    expect(ui().finderOpen).toBe(true);
  });

  it("gives way when the user writes something else", async () => {
    findTerminals.mockResolvedValue(tell(["b"]));
    ask("tell b");
    await waitFor(() => expect(sentence()).toBeVisible());
    type("show b");
    expect(screen.queryByRole("textbox", { name: /passed on/ })).toBeNull();
    findTerminals.mockResolvedValue(found([["b", null]]));
    press("Enter");
    await waitFor(() => expect(openTerminal).toHaveBeenCalledWith("b"));
  });

  it("keeps to the agents of the last request", async () => {
    const usual = look.getMockImplementation()!;
    let finish = () => {};
    look.mockImplementationOnce(async (id) => {
      await new Promise<void>((resolve) => (finish = resolve));
      return usual(id);
    });
    findTerminals.mockResolvedValueOnce(tell(["a"]));
    ask("tell a");
    await waitFor(() => expect(look).toHaveBeenCalledWith("a"));
    findTerminals.mockResolvedValueOnce(tell(["b"]));
    type("tell b");
    press("Enter");
    await waitFor(() => expect(sentence()).toBeVisible());
    await act(async () => finish());
    expect(names()[0]).toContain("b terminal");
    expect(screen.getByRole("button", { name: "Pass on" })).toBeEnabled();
  });

  it("says so when no agent fits", async () => {
    findTerminals.mockResolvedValue(
      found([], "No agent does that.", false, "Stop."),
    );
    ask("tell the moon agent to stop");
    expect(await screen.findByText("No agent does that.")).toBeVisible();
    expect(screen.queryByRole("textbox", { name: /passed on/ })).toBeNull();
  });
});
