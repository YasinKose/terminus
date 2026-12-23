import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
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
  ClaudeSession,
  ClaudeSessions,
} from "@/lib/tauri/claude";
import type { WorkspaceApi } from "@/lib/tauri/workspaces";
import {
  importClaudeSessions,
  openClaudeImport,
  resetClaudeImportForTests,
  useClaudeImport,
} from "./claudeImport";
import { ImportClaudeButton } from "./ImportClaudeButton";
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
  ...patch,
});
const listSessions = vi.fn<ClaudeApi["listSessions"]>();
const ensureDefaultWorkspace =
  vi.fn<WorkspaceApi["ensureDefaultWorkspace"]>();
const saveWorkspace = vi.fn<WorkspaceApi["saveWorkspace"]>();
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
  setClaudeApi({
    listSessions,
    resume: async () => "started",
    sessionOf: async () => null,
  });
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
afterEach(cleanup);

describe("choosing sessions", () => {
  it("preselects recent ones and leaves out those already here", async () => {
    render(<ImportClaudeDialog />);
    await act(() => openClaudeImport("shop"));
    expect(box(/Refund flow/)).toBeChecked();
    expect(box(/Refund flow/)).toHaveAccessibleName(/api · main/);
    expect(box(/Untitled session/)).toBeChecked();
    expect(box(/Old work/)).not.toBeChecked();
    expect(box(/Busy.*Open in a terminal now/)).toBeDisabled();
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
