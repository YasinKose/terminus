import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { toast } from "sonner";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createTerminalLeaf } from "@/features/panes/model";
import { parseRoot } from "@/features/panes/parseRoot";
import { collectTerminals, collectVisibleIds } from "@/features/panes/tree";
import { openProjectFolder } from "@/features/projects/openProjectFolder";
import { useProfileStore } from "@/features/profiles/profileStore";
import { useProjectStore } from "@/features/projects/projectStore";
import {
  resetSessionMemoryForTests,
  setSessionMemoryApi,
  useSessionMemory,
} from "@/features/sessions/sessionMemory";
import { useWorkspaceStore } from "@/features/workspaces/workspaceStore";
import type {
  ClaudeApi,
  ClaudeSearch,
  ClaudeSession,
  ClaudeSessions,
} from "@/lib/tauri/claude";
import { fakeClaudeApi } from "@/test/claudeApi";
import type { WorkspaceApi } from "@/lib/tauri/workspaces";
import {
  closeClaudeImport,
  importClaudeSessions,
  openClaudeImport,
  resetClaudeImportForTests,
  useClaudeImport,
} from "./claudeImport";
import { ImportClaudeButton, LOOK_AGAIN_MS } from "./ImportClaudeButton";
import { ImportClaudeDialog } from "./ImportClaudeDialog";
import { resetClaudeResumeForTests, setClaudeApi } from "./resume";

const DAY = 86_400_000;
const id = (n: number) => `0b9d6a52-6c1e-4a53-9d0a-0f0c6f4f1a0${n}`;
const session = (
  n: number,
  title: string | null,
  patch: Partial<ClaudeSession> = {},
): ClaudeSession => ({
  id: id(n),
  title,
  cwd: "/shop",
  branch: "main",
  updatedAt: Date.now() - DAY,
  running: false,
  movable: false,
  closeThere: false,
  ...patch,
});
const listSessions = vi.fn<ClaudeApi["listSessions"]>();
const endSession = vi.fn<ClaudeApi["endSession"]>();
const searchSessions = vi.fn<ClaudeApi["searchSessions"]>();
const cancelSearch = vi.fn<ClaudeApi["cancelSearch"]>();
const ensureDefaultWorkspace =
  vi.fn<WorkspaceApi["ensureDefaultWorkspace"]>();
const saveWorkspace = vi.fn<WorkspaceApi["saveWorkspace"]>();
const nothingFound: ClaudeSearch = {
  state: "found",
  matches: [],
  reply: null,
  isAnswer: false,
  tell: null,
};
const project = {
  id: "shop",
  canonicalPath: "/shop",
  displayName: "Shop",
  color: "#fff",
  lastActiveWorkspaceId: "w1",
  createdAt: 0,
  updatedAt: 0,
};
const root = () =>
  parseRoot(useWorkspaceStore.getState().getWorkspace("w1")?.rootJson);
const box = (name: RegExp) => screen.getByRole("checkbox", { name });

beforeEach(() => {
  resetClaudeImportForTests();
  resetClaudeResumeForTests();
  resetSessionMemoryForTests();
  setSessionMemoryApi({ saveSetting: async () => undefined });
  setClaudeApi(
    fakeClaudeApi({ listSessions, endSession, searchSessions, cancelSearch }),
  );
  endSession.mockReset().mockResolvedValue(true);
  searchSessions.mockReset();
  cancelSearch.mockReset().mockResolvedValue();
  listSessions.mockReset().mockResolvedValue({
    available: true,
    sessions: [
      session(1, "Refund flow", { cwd: "/shop/api" }),
      session(2, "Old work", { updatedAt: Date.now() - 20 * DAY }),
      session(3, "Busy", { running: true }),
      session(4, "Already here"),
      session(5, null),
    ],
  });
  saveWorkspace.mockReset().mockImplementation(async (record) => record);
  const api = {
    addProject: async () => project,
    ensureDefaultWorkspace,
    saveWorkspace,
    setLastActiveWorkspace: async () => project,
  } as Partial<WorkspaceApi> as WorkspaceApi;
  useProjectStore.getState().setApi(api);
  useWorkspaceStore.getState().setApi(api);
  useProjectStore.setState({ projects: [project], activeProjectId: "shop" });
  const leaf = createTerminalLeaf("a");
  useWorkspaceStore.setState({
    activeWorkspaceId: "w1",
    workspaces: [
      {
        id: "w1",
        projectId: "shop",
        name: "Main",
        rootJson: JSON.stringify(leaf),
        activePaneId: "a",
        position: 0,
        createdAt: 0,
        updatedAt: 0,
        initialized: true,
      },
    ],
  });
  useSessionMemory.getState().remember("a", { claude: id(4) });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("choosing sessions", () => {
  it("preselects recent ones and leaves out those already here", async () => {
    render(<ImportClaudeDialog />);
    await act(() => openClaudeImport("shop"));
    expect(box(/Refund flow/)).toBeChecked();
    expect(box(/Refund flow/)).toHaveAccessibleName(/api · main/);
    expect(box(/Untitled session/)).toBeChecked();
    expect(box(/Old work/)).not.toBeChecked();
    expect(box(/Busy.*Running now, cannot be moved here/)).toBeDisabled();
    expect(screen.queryByText("Already here")).toBeNull();
  });

  it("adds them hidden, in their folder, in one save", async () => {
    render(<ImportClaudeDialog />);
    await act(() => openClaudeImport("shop"));
    await userEvent.click(box(/Untitled/));
    await userEvent.click(box(/Old work/));
    await userEvent.click(
      screen.getByRole("button", { name: "Bring in 2 sessions" }),
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(saveWorkspace).toHaveBeenCalledOnce();
    expect(collectVisibleIds(root())).toEqual(["a"]);
    const [, refund, old] = collectTerminals(root());
    expect(refund).toMatchObject({ hidden: true, initialCwd: "/shop/api" });
    const { entries } = useSessionMemory.getState();
    expect(entries[refund!.id]).toEqual({
      title: "Claude · Refund flow",
      claude: id(1),
      claudeTitle: "Refund flow",
      autoResume: true,
    });
    expect(entries[old!.id]?.claude).toBe(id(2));
  });

  it("makes a workspace first when the project has none", async () => {
    const [workspace] = useWorkspaceStore.getState().workspaces;
    useWorkspaceStore.setState({ workspaces: [], activeWorkspaceId: null });
    ensureDefaultWorkspace.mockResolvedValue({ ...workspace!, rootJson: null });
    await importClaudeSessions("shop", [session(1, "Refund flow")]);
    expect(collectTerminals(root())).toHaveLength(1);
  });

  it("remembers nothing when the save fails", async () => {
    saveWorkspace.mockRejectedValue(new Error("disk full"));
    render(<ImportClaudeDialog />);
    await act(() => openClaudeImport("shop"));
    await userEvent.click(
      screen.getByRole("button", { name: "Bring in 2 sessions" }),
    );
    await waitFor(() =>
      expect(Object.keys(useSessionMemory.getState().entries)).toEqual(["a"]),
    );
    expect(screen.getByRole("dialog")).toBeVisible();
  });
});

it("adds nothing when what belongs to it cannot be saved", async () => {
  setSessionMemoryApi({
    saveSetting: async () => {
      throw new Error("disk full");
    },
  });
  await expect(
    importClaudeSessions("shop", [session(1, "Refund flow")]),
  ).rejects.toThrow("disk full");
  expect(saveWorkspace).not.toHaveBeenCalled();
  expect(Object.keys(useSessionMemory.getState().entries)).toEqual(["a"]);
});

describe("sessions that are open in another terminal", () => {
  const elsewhere = { running: true, movable: true };
  const open = async () => {
    listSessions.mockResolvedValue({
      available: true,
      sessions: [
        session(1, "Refund flow", elsewhere),
        session(2, "Fonts", elsewhere),
        session(3, "Closed one"),
      ],
    });
    render(<ImportClaudeDialog />);
    await act(() => openClaudeImport("shop"));
  };
  const press = (name: string) =>
    userEvent.click(screen.getByRole("button", { name }));
  const titles = () =>
    Object.values(useSessionMemory.getState().entries)
      .map(({ claudeTitle }) => claudeTitle)
      .filter(Boolean);

  it("are ended there only after the user agreed", async () => {
    await open();
    expect(box(/Refund flow.*Open in another terminal/)).not.toBeChecked();
    await userEvent.click(box(/Refund flow/));
    await press("Bring in 2 sessions");
    expect(
      screen.getByText("This session is open in another terminal"),
    ).toBeVisible();
    expect(screen.queryByText("Closed one")).toBeNull();
    await press("Back");
    expect(box(/Refund flow/)).toBeChecked();
    expect(endSession).not.toHaveBeenCalled();
    await press("Bring in 2 sessions");
    await press("Close there and bring in");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(endSession.mock.calls).toEqual([[id(1)]]);
    expect(titles()).toEqual(["Refund flow", "Closed one"]);
  });

  it("stay where they are when they do not end", async () => {
    await open();
    await userEvent.click(box(/Select all/));
    endSession.mockImplementation(async (claude) => claude !== id(1));
    const warning = vi.spyOn(toast, "warning");
    await press("Bring in 3 sessions");
    await press("Close there and bring in");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(warning).toHaveBeenCalledExactlyOnceWith(
      expect.stringMatching(/^1 session could not be closed/),
      { description: "Refund flow" },
    );
    // Once it is closed there, it can go on here.
    expect(titles()).toEqual(["Refund flow", "Fonts", "Closed one"]);
  });

  it.each([
    ["once the user closed them", { running: true, movable: true }, /Open in another terminal/],
    ["on Windows, too", { running: true, closeThere: true }, /close it there first/],
  ])("are looked for again %s", async (_, refund, state) => {
    const list = (patch: Partial<ClaudeSession>) =>
      listSessions.mockResolvedValue({
        available: true,
        sessions: [session(1, "Refund flow", patch), session(3, "Closed one")],
      });
    list(refund);
    render(<ImportClaudeDialog />);
    await act(() => openClaudeImport("shop"));
    expect(box(/Refund flow/)).toHaveAccessibleName(state);
    await userEvent.click(box(/Closed one/));
    list({});
    fireEvent.focus(window);
    await waitFor(() => expect(box(/Refund flow/)).not.toHaveAccessibleName(state));
    expect(box(/Refund flow/)).toBeEnabled();
    expect(box(/Closed one/)).not.toBeChecked();
    listSessions.mockClear();
    fireEvent.focus(window);
    expect(listSessions).not.toHaveBeenCalled();
  });

  it("are no longer chosen once they were opened elsewhere", async () => {
    const list = (patch: Partial<ClaudeSession>) =>
      listSessions.mockResolvedValue({
        available: true,
        sessions: [
          session(1, "Refund flow", { running: true, closeThere: true }),
          session(3, "Closed one", patch),
        ],
      });
    list({});
    render(<ImportClaudeDialog />);
    await act(() => openClaudeImport("shop"));
    expect(box(/Closed one/)).toBeChecked();
    list({ running: true, closeThere: true });
    fireEvent.focus(window);
    await waitFor(() => expect(box(/Closed one/)).toBeDisabled());
    expect(box(/Closed one/)).not.toBeChecked();
    expect(screen.getByRole("button", { name: /Bring in|Add/ })).toBeDisabled();
  });

  it("are not ended before they have a place here", async () => {
    saveWorkspace.mockRejectedValueOnce(new Error("disk full"));
    await open();
    await userEvent.click(box(/Refund flow/));
    await press("Bring in 2 sessions");
    await press("Close there and bring in");
    await waitFor(() => expect(saveWorkspace).toHaveBeenCalledOnce());
    expect(endSession).not.toHaveBeenCalled();
    await press("Close there and bring in");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(titles()).toEqual(["Refund flow", "Closed one"]);
  });

  it("keep the dialog open until all is done, and come only once", async () => {
    await open();
    await userEvent.click(box(/Refund flow/));
    let end: (ended: boolean) => void = () => undefined;
    endSession.mockReturnValue(new Promise((resolve) => (end = resolve)));
    await press("Bring in 2 sessions");
    expect(screen.getByRole("alert")).toHaveTextContent(/open in another/);
    await press("Close there and bring in");
    await waitFor(() => expect(endSession).toHaveBeenCalledOnce());
    await userEvent.keyboard("{Escape}");
    await openClaudeImport("shop");
    expect(screen.getByRole("dialog")).toBeVisible();
    expect(screen.getByRole("button", { name: "Back" })).toBeDisabled();
    await act(async () => end(true));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await importClaudeSessions("shop", [session(1, "Refund flow")]);
    expect(titles()).toEqual(["Refund flow", "Closed one"]);
  });

  it("are not ended when there is no place for them", async () => {
    useWorkspaceStore.setState({ workspaces: [], activeWorkspaceId: null });
    ensureDefaultWorkspace.mockRejectedValue(new Error("disk full"));
    await expect(
      importClaudeSessions("shop", [session(1, "Refund flow", elsewhere)]),
    ).rejects.toThrow();
    expect(endSession).not.toHaveBeenCalled();
  });
});

describe("looking for a session", () => {
  const open = async () => {
    render(<ImportClaudeDialog />);
    await act(() => openClaudeImport("shop"));
  };
  const names = () =>
    screen
      .getAllByRole("checkbox")
      .slice(1)
      .map((found) => (found as HTMLInputElement).labels?.[0]?.textContent);
  const submit = () => screen.getByRole("button", { name: /^Bring in/ });
  const field = () =>
    screen.getByRole("textbox", { name: /Describe the session/ });

  it("finds names, folders and branches, whatever the case or accents", async () => {
    listSessions.mockResolvedValue({
      available: true,
      sessions: [
        session(1, "İade akışı", { cwd: "/shop/api" }),
        session(2, "Fontlar", { branch: "fix/ISI-haritası" }),
      ],
    });
    await open();
    for (const [text, found] of [
      ["API iade", "İade akışı"],
      ["isi hari", "Fontlar"],
      ["AKISI", "İade akışı"],
    ] as const) {
      await userEvent.clear(field());
      await userEvent.type(field(), text);
      expect(names()).toEqual([expect.stringContaining(found)]);
    }
    await userEvent.clear(field());
    // The folder of the project itself is no difference between them.
    await userEvent.type(field(), "shop");
    expect(screen.getByText(/Press Enter to ask Claude/)).toBeVisible();
    expect(searchSessions).not.toHaveBeenCalled();
  });

  it("does not bring in recent ones that the user did not see", async () => {
    await open();
    expect(submit()).toHaveTextContent("Bring in 2 sessions");
    await userEvent.type(field(), "old");
    expect(submit()).toBeDisabled();
    await userEvent.click(box(/Old work/));
    await userEvent.clear(field());
    expect(submit()).toHaveTextContent("Bring in 1 session");
    expect(box(/Refund flow/)).not.toBeChecked();
    await userEvent.type(field(), "refund");
    await userEvent.click(box(/Select all/));
    expect(submit()).toHaveTextContent("Bring in 2 sessions");
  });

  it("leaves out recent ones also after the user chose another", async () => {
    await open();
    await userEvent.click(box(/Old work/));
    expect(submit()).toHaveTextContent("Bring in 3 sessions");
    await userEvent.type(field(), "busy");
    expect(submit()).toHaveTextContent("Bring in 1 session");
    await userEvent.clear(field());
    expect(submit()).toHaveTextContent("Bring in 3 sessions");
  });

  it("shows what Claude found, best first, with the reason", async () => {
    await open();
    searchSessions.mockResolvedValue({
      state: "found",
      matches: [
        { id: id(2), why: "about the printer" },
        { id: id(9), why: "unknown" },
        { id: id(1), why: null },
      ],
      reply: "Two sessions are about the printer.",
      isAnswer: false,
      tell: null,
    });
    await userEvent.type(field(), "the printer one{Enter}");
    await screen.findByText("Two sessions are about the printer.");
    expect(searchSessions).toHaveBeenCalledExactlyOnceWith(
      expect.any(Number),
      "shop",
      "the printer one",
      [id(1), id(2), id(3), id(5)],
    );
    expect(names()).toEqual([
      expect.stringMatching(/Old work.*about the printer/),
      expect.stringContaining("Refund flow"),
    ]);
    expect(submit()).toBeDisabled();
    await userEvent.click(screen.getByRole("button", { name: "Show all" }));
    expect(names()).toHaveLength(4);
    expect(field()).toHaveValue("");
    expect(field()).toHaveFocus();
  });

  it("says why there is no answer and keeps the list", async () => {
    await open();
    await userEvent.type(field(), "printer");
    const ask = () =>
      userEvent.click(screen.getByRole("button", { name: "Ask Claude" }));
    searchSessions.mockResolvedValueOnce({ state: "failed", said: "No login" });
    await ask();
    await screen.findByText("Claude gave no answer. No login");
    searchSessions.mockResolvedValueOnce({ state: "timedOut" });
    await ask();
    await screen.findByText(/did not answer in time/);
    searchSessions.mockResolvedValueOnce({ state: "noClaude" });
    await ask();
    await screen.findByText(/command was not found/);
    searchSessions.mockResolvedValueOnce({
      state: "outdated",
      program: "C:\\old\\claude.exe",
    });
    await ask();
    await screen.findByText(/too old: C:\\old\\claude\.exe/);
    expect(names()).toHaveLength(4);
    searchSessions.mockResolvedValueOnce({
      state: "found",
      matches: [],
      reply: null,
      isAnswer: false,
      tell: null,
    });
    await ask();
    await screen.findByText("Claude found no session that fits.");
    expect(screen.getByText(/Only the sessions of “Shop”/)).toBeVisible();
    expect(names()).toHaveLength(0);
    // Another text is another search.
    await userEvent.clear(field());
    await userEvent.type(field(), "refund");
    expect(screen.queryByText("Claude found no session that fits.")).toBeNull();
    expect(names()).toEqual([expect.stringContaining("Refund flow")]);
  });

  it("does not change what the user is asked to confirm", async () => {
    listSessions.mockResolvedValue({
      available: true,
      sessions: [
        session(1, "Refund flow", { running: true, movable: true }),
        session(2, "Fonts"),
      ],
    });
    await open();
    await userEvent.click(box(/Refund flow/));
    let late: (value: ClaudeSearch) => void = () => undefined;
    searchSessions.mockReturnValue(new Promise((resolve) => (late = resolve)));
    await userEvent.type(field(), "printer{Enter}");
    expect(screen.getByRole("status")).toHaveTextContent(
      "Claude was asked and looks through 2 sessions…",
    );
    expect(document.querySelector("ul")).toHaveAttribute("inert");
    expect(box(/Select all/)).toBeDisabled();
    expect(submit()).toHaveTextContent("Bring in 1 session");
    await userEvent.click(submit());
    expect(cancelSearch).toHaveBeenCalledOnce();
    await act(async () => late(nothingFound));
    await userEvent.click(
      screen.getByRole("button", { name: "Close there and bring in" }),
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    const { entries } = useSessionMemory.getState();
    const added = collectTerminals(root()).filter(({ id }) => id !== "a");
    expect(added.map((leaf) => entries[leaf.id]?.claude)).toEqual([id(1)]);
    expect(endSession.mock.calls).toEqual([[id(1)]]);
  });

  it("ends a question that nobody waits for", async () => {
    await open();
    await userEvent.type(field(), "printer");
    const answers: ((value: ClaudeSearch) => void)[] = [];
    searchSessions.mockImplementation(
      () => new Promise((resolve) => answers.push(resolve)),
    );
    const ask = () =>
      userEvent.click(screen.getByRole("button", { name: "Ask Claude" }));
    const cancel = () => screen.getByRole("button", { name: "Cancel" });
    await ask();
    await userEvent.click(cancel());
    const number = (call: number) => searchSessions.mock.calls[call]![0];
    expect(cancelSearch.mock.calls).toEqual([[number(0)]]);
    await ask();
    expect(number(1)).toBeGreaterThan(number(0));
    // The answer to the question before comes late.
    await act(async () => answers[0]!(nothingFound));
    expect(cancel()).toBeVisible();
    await userEvent.keyboard("{Escape}");
    await waitFor(() =>
      expect(cancelSearch.mock.calls).toEqual([[number(0)], [number(1)]]),
    );
  });
});

it("shows the sessions of the last time it was opened", async () => {
  render(<ImportClaudeDialog />);
  let fail: (error: Error) => void = () => undefined;
  listSessions.mockReturnValueOnce(new Promise((_, no) => (fail = no)));
  const first = act(() => openClaudeImport("shop"));
  await waitFor(() => expect(listSessions).toHaveBeenCalledOnce());
  await userEvent.keyboard("{Escape}");
  await act(() => openClaudeImport("shop"));
  fail(new Error("too late"));
  await first;
  expect(box(/Refund flow/)).toBeVisible();
});

it("ends nothing that is here already", async () => {
  useSessionMemory.getState().remember("a", { claude: id(1) });
  const open = session(1, "Refund flow", { running: true, movable: true });
  expect(await importClaudeSessions("shop", [open])).toEqual({
    added: 0,
    kept: [],
  });
  expect(endSession).not.toHaveBeenCalled();
});

describe("when it is offered", () => {
  const folder = { openDirectory: async () => "/shop" };

  it("asks once, for a project that is new", async () => {
    useProjectStore.setState({ projects: [] });
    await openProjectFolder(folder);
    await waitFor(() =>
      expect(useClaudeImport.getState().projectId).toBe("shop"),
    );
    resetClaudeImportForTests();
    listSessions.mockClear();
    await openProjectFolder(folder);
    expect(listSessions).not.toHaveBeenCalled();
  });

  it("does not ask again after the user has opened it", async () => {
    useProjectStore.setState({ projects: [] });
    let late: (value: ClaudeSessions) => void = () => undefined;
    listSessions.mockReturnValueOnce(new Promise((resolve) => (late = resolve)));
    await openProjectFolder(folder);
    await waitFor(() => expect(listSessions).toHaveBeenCalledOnce());
    await openClaudeImport("shop");
    closeClaudeImport();
    await act(async () =>
      late({ available: true, sessions: [session(1, "Refund flow")] }),
    );
    expect(useClaudeImport.getState().projectId).toBeNull();
  });

  it("does not ask when nothing can be brought in", async () => {
    useProjectStore.setState({ projects: [] });
    listSessions.mockResolvedValue({
      available: true,
      sessions: [session(3, "Busy", { running: true })],
    });
    await openProjectFolder(folder);
    await waitFor(() =>
      expect(useClaudeImport.getState().available).toBe(true),
    );
    expect(useClaudeImport.getState().projectId).toBeNull();
  });

  it("has a button only where Claude was used", async () => {
    listSessions.mockResolvedValue({ available: false, sessions: [] });
    const { unmount } = render(<ImportClaudeButton projectId="shop" />);
    await waitFor(() =>
      expect(useClaudeImport.getState().available).toBe(false),
    );
    expect(screen.queryByRole("button")).toBeNull();
    unmount();
    resetClaudeImportForTests();
    listSessions.mockResolvedValue({ available: true, sessions: [] });
    render(<ImportClaudeButton projectId="shop" />);
    expect(
      await screen.findByRole("button", { name: "Bring in Claude sessions" }),
    ).toBeVisible();
  });

  it("looks again later when nobody can tell now", async () => {
    vi.useFakeTimers();
    try {
      listSessions.mockRejectedValueOnce({ code: "WSL_NO_ANSWER" });
      listSessions.mockResolvedValue({ available: true, sessions: [] });
      render(<ImportClaudeButton projectId="shop" />);
      await act(() => vi.advanceTimersByTimeAsync(LOOK_AGAIN_MS - 1));
      expect(screen.queryByRole("button")).toBeNull();
      await act(() => vi.advanceTimersByTimeAsync(1));
      expect(screen.getByRole("button")).toBeVisible();
      await act(() => vi.advanceTimersByTimeAsync(LOOK_AGAIN_MS * 2));
      expect(listSessions).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  const profile = (id: string, isDefault: boolean) => ({
    id,
    name: id,
    executable: null,
    argsJson: "[]",
    envJson: "{}",
    cwdOverride: null,
    isDefault,
  });

  it("offers the sessions of the profile that is the default now", async () => {
    useProfileStore
      .getState()
      .hydrate([profile("one", true), profile("two", false)]);
    let late: (value: ClaudeSessions) => void = () => {};
    listSessions.mockReturnValueOnce(new Promise((resolve) => (late = resolve)));
    useProjectStore.setState({ projects: [] });
    await openProjectFolder(folder);
    await waitFor(() => expect(listSessions).toHaveBeenCalledOnce());
    listSessions.mockResolvedValue({
      available: true,
      sessions: [session(2, "Of two")],
    });
    useProfileStore
      .getState()
      .hydrate([profile("one", false), profile("two", true)]);
    late({ available: true, sessions: [session(1, "Of one")] });
    await waitFor(() =>
      expect(useClaudeImport.getState().sessions).toEqual([
        expect.objectContaining({ title: "Of two" }),
      ]),
    );
    useProfileStore.getState().hydrate([]);
  });

  it("looks again when another profile becomes the default", async () => {
    useProfileStore.getState().hydrate([profile("one", true), profile("two", false)]);
    listSessions.mockResolvedValue({ available: false, sessions: [] });
    const { rerender } = render(<ImportClaudeButton projectId="shop" />);
    await waitFor(() =>
      expect(useClaudeImport.getState().available).toBe(false),
    );
    rerender(<ImportClaudeButton projectId="blog" />);
    expect(listSessions).toHaveBeenCalledOnce();

    listSessions.mockResolvedValue({ available: true, sessions: [] });
    act(() =>
      useProfileStore
        .getState()
        .hydrate([profile("one", false), profile("two", true)]),
    );
    expect(await screen.findByRole("button")).toBeVisible();

    // An answer for the profile before comes too late.
    let late: (value: ClaudeSessions) => void = () => {};
    listSessions.mockReturnValueOnce(new Promise((resolve) => (late = resolve)));
    act(() =>
      useProfileStore
        .getState()
        .hydrate([profile("one", true), profile("two", false)]),
    );
    listSessions.mockResolvedValue({ available: false, sessions: [] });
    act(() =>
      useProfileStore
        .getState()
        .hydrate([profile("one", false), profile("two", true)]),
    );
    await waitFor(() => expect(screen.queryByRole("button")).toBeNull());
    await act(async () => late({ available: true, sessions: [] }));
    expect(screen.queryByRole("button")).toBeNull();
    act(() => useProfileStore.getState().hydrate([]));
  });
});
