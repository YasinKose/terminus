import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "@/app/App";
import { AppShell } from "@/app/AppShell";
import {
  setProjectStoreWorkspaceBridge,
  useProjectStore,
} from "@/features/projects/projectStore";
import { useUiStore } from "@/features/ui/uiStore";
import { useGitStore } from "@/features/git/gitStore";
import {
  resetClaudeResumeForTests,
  setClaudeApi,
} from "@/features/claude/resume";
import { createTerminalLeaf } from "@/features/panes/model";
import { useTerminalStore } from "@/features/terminal/terminalStore";
import { useSourcePreviewStore } from "@/features/source-preview/sourcePreviewStore";
import { useWorkspaceStore } from "@/features/workspaces/workspaceStore";
import type { ClaudeApi } from "@/lib/tauri/claude";
import type { DialogApi } from "@/lib/tauri/dialog";
import type {
  ProjectRecord,
  WorkspaceRecord,
} from "@/lib/tauri/contracts";
import type { WorkspaceApi } from "@/lib/tauri/workspaces";
import { useRecoveryStore } from "@/features/settings/recoveryStore";
import { useSettingsStore } from "@/features/settings/settingsStore";
import {
  DEFAULT_SHORTCUTS,
} from "@/features/settings/shortcutModel";
import type { RecoveryApi } from "@/lib/tauri/recovery";
import type { GitApi } from "@/lib/tauri/git";
import type { SourceFileApi } from "@/lib/tauri/sourceFiles";

vi.mock("@/features/terminal/TerminalPane", () => ({
  TerminalPane: ({ sessionId }: { sessionId: string }) => (
    <div data-testid={`terminal-${sessionId}`}>terminal:{sessionId}</div>
  ),
}));

vi.mock("@/features/source-preview/SourceCodeView", () => ({
  sourceLanguageName: () => "TypeScript",
  SourceCodeView: ({ value }: { value: string }) => (
    <pre data-testid="source-code-view">{value}</pre>
  ),
}));

function project(
  id: string,
  path: string,
  lastActiveWorkspaceId: string | null = null,
): ProjectRecord {
  return {
    id,
    canonicalPath: path,
    displayName: path.split("/").pop() ?? path,
    color: "#1DB954",
    lastActiveWorkspaceId,
    createdAt: 1,
    updatedAt: 1,
  };
}

function workspace(
  id: string,
  projectId: string,
  name: string,
  position: number,
): WorkspaceRecord {
  return {
    id,
    projectId,
    name,
    rootJson: null,
    activePaneId: null,
    position,
    createdAt: 1,
    updatedAt: 1,
  };
}

function createMockApi(seed?: {
  projects?: ProjectRecord[];
  workspaces?: WorkspaceRecord[];
}): WorkspaceApi {
  let projects = seed?.projects ? [...seed.projects] : [];
  let workspaces = seed?.workspaces ? [...seed.workspaces] : [];

  return {
    loadBootstrapState: async () => ({
      projects: [...projects],
      workspaces: [...workspaces],
      profiles: [],
      settings: {},
    }),
    addProject: async (input) => {
      const existing = projects.find((p) => p.canonicalPath === input.path);
      if (existing) {
        return existing;
      }
      const p = project(`p-${projects.length + 1}`, input.path);
      p.displayName = input.displayName ?? p.displayName;
      projects = [...projects, p];
      return p;
    },
    removeProject: async (projectId) => {
      projects = projects.filter((p) => p.id !== projectId);
      workspaces = workspaces.filter((w) => w.projectId !== projectId);
    },
    renameProject: async (projectId, displayName) => {
      const next = projects
        .map((p) => (p.id === projectId ? { ...p, displayName } : p))
        .find((p) => p.id === projectId)!;
      projects = projects.map((p) => (p.id === projectId ? next : p));
      return next;
    },
    ensureDefaultWorkspace: async (projectId) => {
      const found = workspaces.find((w) => w.projectId === projectId);
      if (found) return found;
      const ws = workspace("ws-1", projectId, "Workspace 1", 0);
      workspaces = [...workspaces, ws];
      return ws;
    },
    setLastActiveWorkspace: async (projectId, workspaceId) => {
      projects = projects.map((p) =>
        p.id === projectId
          ? { ...p, lastActiveWorkspaceId: workspaceId }
          : p,
      );
      return projects.find((p) => p.id === projectId)!;
    },
    saveWorkspace: async (ws) => {
      const exists = workspaces.some((w) => w.id === ws.id);
      workspaces = exists
        ? workspaces.map((w) => (w.id === ws.id ? ws : w))
        : [...workspaces, ws];
      return ws;
    },
    saveTwoWorkspaces: async (first, second) => {
      for (const ws of [first, second]) {
        const exists = workspaces.some((w) => w.id === ws.id);
        workspaces = exists
          ? workspaces.map((w) => (w.id === ws.id ? ws : w))
          : [...workspaces, ws];
      }
      return [first, second];
    },
    deleteWorkspace: async (workspaceId) => {
      workspaces = workspaces.filter((w) => w.id !== workspaceId);
    },
  };
}

function recoveryFromWorkspaceApi(api: WorkspaceApi): RecoveryApi {
  return {
    bootstrapApp: async () => ({
      status: "ready",
      state: await api.loadBootstrapState(),
    }),
    retryBootstrap: async () => ({
      status: "ready",
      state: await api.loadBootstrapState(),
    }),
    backupDatabase: async () => ({
      backupPath: "/tmp/mock.backup",
      backupAvailable: true,
    }),
    resetDatabase: async () => ({
      status: "ready",
      state: await api.loadBootstrapState(),
    }),
    revealDatabaseDir: async () => {},
    recoveryStatus: async () => ({
      error: "",
      databasePath: "/tmp/terminus.db",
      backupAvailable: false,
    }),
  };
}

function resetStores(api: WorkspaceApi) {
  useProjectStore.setState({
    projects: [],
    activeProjectId: null,
    bootstrapped: false,
  });
  useWorkspaceStore.setState({
    workspaces: [],
    activeWorkspaceId: null,
  });
  useUiStore.setState({
    sidebarCollapsed: false,
    sidePanel: null,
    gitPanelOpen: false,
  });
  useSourcePreviewStore.setState({
    projectId: null,
    path: null,
    status: null,
    document: null,
    loading: false,
    error: null,
    active: false,
  });
  useSettingsStore.setState({
    shortcuts: { ...DEFAULT_SHORTCUTS },
    shortcutRecording: false,
    settingsOpen: false,
    zenMode: false,
  });
  useRecoveryStore.setState({
    status: { kind: "idle" },
    busy: false,
    forceConfirmOpen: false,
    lastMessage: null,
  });
  useProjectStore.getState().setApi(api);
  useWorkspaceStore.getState().setApi(api);
  useRecoveryStore.getState().setApi(recoveryFromWorkspaceApi(api));
  setProjectStoreWorkspaceBridge(useWorkspaceStore.getState());
}

describe("App shell", () => {
  afterEach(() => {
    cleanup();
  });

  beforeEach(() => {
    vi.stubGlobal("crypto", {
      randomUUID: () => "term-leaf-1",
    });
  });

  it("opens a folder and shows the project shell", async () => {
    const api = createMockApi();
    resetStores(api);
    useProjectStore.getState().hydrate([]);
    const dialog: DialogApi = {
      openDirectory: vi.fn().mockResolvedValue("/Users/me/demo"),
    };
    const user = userEvent.setup();
    const { container } = render(
      <App dialogApi={dialog} autoBootstrap={false} />,
    );

    await user.click(screen.getByRole("button", { name: /open project/i }));

    await waitFor(() => {
      expect(
        within(container).getByTestId("project-row-p-1"),
      ).toHaveAccessibleName("demo");
    });
    expect(
      within(container).getByRole("button", { name: /^workspace 1/i }),
    ).toHaveAttribute("aria-current", "page");
    expect(dialog.openDirectory).toHaveBeenCalled();
  });

  it("selects existing project when path is a duplicate", async () => {
    const existing = project("p1", "/Users/me/demo", "ws1");
    const ws = workspace("ws1", "p1", "Workspace 1", 0);
    const api = createMockApi({ projects: [existing], workspaces: [ws] });
    resetStores(api);
    await useProjectStore.getState().bootstrap();
    await useProjectStore.getState().selectProject("p1");

    const dialog: DialogApi = {
      openDirectory: vi.fn().mockResolvedValue("/Users/me/demo"),
    };
    const user = userEvent.setup();
    const { container } = render(
      <AppShell dialogApi={dialog} workspaceApi={api} />,
    );

    await user.click(
      within(container).getByRole("button", { name: /open project/i }),
    );

    await waitFor(() => {
      expect(useProjectStore.getState().projects).toHaveLength(1);
      expect(useProjectStore.getState().activeProjectId).toBe("p1");
    });
  });

  it("switches projects and restores last workspace", async () => {
    const p1 = project("p1", "/a", "w1");
    const p2 = project("p2", "/b", "w2");
    const w1 = workspace("w1", "p1", "Alpha", 0);
    const w2 = workspace("w2", "p2", "Beta", 0);
    const api = createMockApi({
      projects: [p1, p2],
      workspaces: [w1, w2],
    });
    resetStores(api);
    await useProjectStore.getState().bootstrap();
    await useProjectStore.getState().selectProject("p1");

    const user = userEvent.setup();
    const { container } = render(
      <AppShell
        dialogApi={{ openDirectory: async () => null }}
        workspaceApi={api}
      />,
    );

    expect(
      within(container).getByRole("button", { name: /^Alpha/ }),
    ).toHaveAttribute("aria-current", "page");

    await user.click(within(container).getByTestId("project-row-p2"));

    await waitFor(() => {
      expect(useProjectStore.getState().activeProjectId).toBe("p2");
      expect(useWorkspaceStore.getState().activeWorkspaceId).toBe("w2");
    });
    expect(
      within(container).getByRole("button", { name: /^Beta/ }),
    ).toHaveAttribute("aria-current", "page");
  });

  it("shows what Claude finds in another project, and comes back", async () => {
    const withTerminal = (ws: WorkspaceRecord, id: string) => ({
      ...ws,
      rootJson: JSON.stringify(createTerminalLeaf(id, { titleOverride: id })),
      activePaneId: id,
    });
    const api = createMockApi({
      projects: [project("p1", "/a", "w1"), project("p2", "/b", "w2")],
      workspaces: [
        withTerminal(workspace("w1", "p1", "Alpha", 0), "here"),
        withTerminal(workspace("w2", "p2", "Beta", 0), "vpn"),
        withTerminal(workspace("w3", "p2", "Gamma", 1), "late"),
      ],
    });
    resetStores(api);
    await useProjectStore.getState().bootstrap();
    await useProjectStore.getState().selectProject("p2");
    await useProjectStore.getState().selectProject("p1");
    const terminals = useTerminalStore.getState();
    terminals.ensureSession("here", "p1");
    terminals.ensureSession("vpn", "p2");
    const findTerminals = vi.fn<ClaudeApi["findTerminals"]>().mockResolvedValue({
      state: "found",
      matches: ["vpn", "late"].map((id) => ({ id, why: null })),
      reply: null,
      isAnswer: false,
      tell: null,
    });
    setClaudeApi({
      findTerminals,
      cancelSearch: async () => undefined,
      listSessions: async () => ({ available: false, sessions: [] }),
    } as Partial<ClaudeApi> as ClaudeApi);
    const system = vi.spyOn(navigator, "userAgent", "get");
    system.mockReturnValue("Macintosh");
    render(<AppShell workspaceApi={api} />);
    expect(await screen.findByTestId("terminal-here")).toBeVisible();

    const keys = { key: "Enter", ctrlKey: true, altKey: true, metaKey: true };
    const find = async () => {
      fireEvent.keyDown(window, keys);
      const field = await screen.findByRole("combobox", {
        name: "Find a terminal, ask, or tell an agent",
      });
      fireEvent.change(field, { target: { value: "vpn" } });
      fireEvent.keyDown(field, { key: "Enter" });
      expect(await screen.findByTestId("terminal-vpn")).toBeInTheDocument();
      return field;
    };
    const isIn = () => [
      useProjectStore.getState().activeProjectId,
      useWorkspaceStore.getState().activeWorkspaceId,
    ];

    let field = await find();
    expect(screen.queryByTestId("terminal-here")).toBeNull();
    expect(isIn()).toEqual(["p1", "w1"]);
    fireEvent.keyDown(field, { key: "ArrowDown" });
    expect(
      await screen.findByText("This terminal has not started yet"),
    ).toBeInTheDocument();
    fireEvent.keyDown(field, { key: "Escape" });
    expect(await screen.findByTestId("terminal-here")).toBeInTheDocument();
    expect(screen.queryByTestId("terminal-vpn")).toBeNull();
    expect(isIn()).toEqual(["p1", "w1"]);

    field = await find();
    fireEvent.keyDown(field, { key: "Enter" });
    await waitFor(() => expect(isIn()).toEqual(["p2", "w2"]));
    await waitFor(() => expect(useUiStore.getState().previewed).toBeNull());
    expect(screen.getByTestId("terminal-vpn")).toBeInTheDocument();
    expect(findTerminals).toHaveBeenCalledTimes(2);
    resetClaudeResumeForTests();
    useTerminalStore.setState({ sessions: {} });
  });

  it("goes to the last terminal of another project with Control and Tab", async () => {
    const withTerminal = (ws: WorkspaceRecord, id: string) => ({
      ...ws,
      rootJson: JSON.stringify(createTerminalLeaf(id, { titleOverride: id })),
      activePaneId: id,
    });
    const api = createMockApi({
      projects: [project("p1", "/a", "w1"), project("p2", "/b", "w2")],
      workspaces: [
        withTerminal(workspace("w1", "p1", "Alpha", 0), "here"),
        withTerminal(workspace("w2", "p2", "Beta", 0), "there"),
        withTerminal(workspace("w3", "p2", "Gamma", 1), "late"),
      ],
    });
    resetStores(api);
    await useProjectStore.getState().bootstrap();
    await useProjectStore.getState().selectProject("p2");
    await useProjectStore.getState().selectProject("p1");
    useTerminalStore.getState().ensureSession("here", "p1");
    useTerminalStore.getState().ensureSession("there", "p2");
    render(<AppShell workspaceApi={api} />);
    expect(await screen.findByTestId("terminal-here")).toBeVisible();

    const tab = { key: "Tab", ctrlKey: true };
    fireEvent.keyDown(window, tab);
    fireEvent.keyDown(window, tab);
    const list = await screen.findByRole("listbox", { name: "Terminals" });
    expect(within(list).getAllByRole("option")).toHaveLength(3);
    expect(
      await screen.findByText(/shell starts when you let the keys go/),
    ).toBeInTheDocument();
    fireEvent.keyDown(window, { key: "ArrowUp", ctrlKey: true });
    fireEvent.keyUp(window, { key: "Control" });

    await waitFor(() => {
      expect(useProjectStore.getState().activeProjectId).toBe("p2");
      expect(useWorkspaceStore.getState().activeWorkspaceId).toBe("w2");
      expect(useUiStore.getState().previewed).toBeNull();
    });
    expect(screen.getByTestId("terminal-there")).toBeInTheDocument();
    expect(screen.queryByRole("listbox")).toBeNull();
    useTerminalStore.setState({ sessions: {} });
  });

  it("persists workspace selection from the project tree", async () => {
    const p1 = project("p1", "/a", "w1");
    const w1 = workspace("w1", "p1", "One", 0);
    const w2 = workspace("w2", "p1", "Two", 1);
    const api = createMockApi({ projects: [p1], workspaces: [w1, w2] });
    const persistSelection = vi.spyOn(api, "setLastActiveWorkspace");
    resetStores(api);
    useProjectStore.getState().hydrate([p1]);
    useWorkspaceStore.getState().hydrateFromBootstrap([w1, w2]);
    await useProjectStore.getState().selectProject("p1");
    persistSelection.mockClear();

    const user = userEvent.setup();
    const { container } = render(
      <AppShell
        dialogApi={{ openDirectory: async () => null }}
        workspaceApi={api}
      />,
    );

    await user.click(
      within(container).getByRole("button", { name: /^Two/ }),
    );

    await waitFor(() => {
      expect(persistSelection).toHaveBeenCalledWith("p1", "w2");
    });
  });

  it("opens a Git file in the source workspace and returns to the terminal workspace", async () => {
    const p1 = project("p1", "/a", "w1");
    const w1 = workspace("w1", "p1", "Main", 0);
    const api = createMockApi({ projects: [p1], workspaces: [w1] });
    resetStores(api);
    await useProjectStore.getState().bootstrap();
    await useProjectStore.getState().selectProject("p1");

    const gitApi: GitApi = {
      locate: vi.fn(async () => ({
        root: "/a",
        worktrees: [{ root: "/a", name: "a", branch: "main", isMain: true }],
        work: null,
        isOfProject: false,
      })),
      status: vi.fn(async () => ({
        isRepo: true,
        commitKey: "",
        branch: "main",
        detachedAt: null,
        upstream: null,
        ahead: 0,
        behind: 0,
        files: [
          {
            path: "src/app.ts",
            status: "modified",
            staged: false,
            unstaged: true,
            untracked: false,
          },
        ],
        hasConflicts: false,
      })),
      diffFile: vi.fn(),
      stage: vi.fn(async () => {}),
      unstage: vi.fn(async () => {}),
      commit: vi.fn(async () => "commit"),
      branches: vi.fn(async () => []),
      checkout: vi.fn(async () => {}),
      createBranch: vi.fn(async () => {}),
      stashList: vi.fn(async () => []),
      stashPush: vi.fn(async () => {}),
      stashPop: vi.fn(async () => {}),
    };
    const sourceApi: SourceFileApi = {
      read: vi.fn(async () => ({
        path: "src/app.ts",
        content: "export const app = true;\n",
        byteSize: 25,
        source: "worktree" as const,
      })),
    };
    useGitStore.getState().setApi(gitApi);
    useSourcePreviewStore.getState().setApi(sourceApi);
    useUiStore.setState({ sidePanel: "git", gitPanelOpen: true });

    const user = userEvent.setup();
    render(
      <AppShell
        dialogApi={{ openDirectory: async () => null }}
        workspaceApi={api}
      />,
    );

    await user.click(await screen.findByTitle("src/app.ts"));

    expect(
      await screen.findByRole("region", { name: "Source preview" }),
    ).toBeVisible();
    expect(sourceApi.read).toHaveBeenCalledWith("/a", "src/app.ts");
    const view = screen.getByTestId("source-code-view");
    expect(view).toHaveTextContent("export const app = true;");

    // A look at a terminal leaves it where the user reads.
    useWorkspaceStore.setState(({ workspaces }) => ({
      workspaces: workspaces.map((ws) => ({
        ...ws,
        rootJson: JSON.stringify(createTerminalLeaf("beside")),
      })),
    }));
    act(() => useUiStore.setState({ previewed: "beside" }));
    expect(view.closest("[inert]")).not.toBeNull();
    act(() => useUiStore.setState({ previewed: null }));
    expect(view.closest("[inert]")).toBeNull();
    expect(screen.getByTestId("source-code-view")).toBe(view);

    await user.click(screen.getByRole("button", { name: /^Main/ }));

    await waitFor(() =>
      expect(
        screen.queryByRole("region", { name: "Source preview" }),
      ).not.toBeInTheDocument(),
    );
    expect(useSourcePreviewStore.getState().active).toBe(false);
  });

  it("shows the terminals of another workspace instead of an open file", async () => {
    const api = createMockApi({
      projects: [project("p1", "/a", "w1")],
      workspaces: [
        workspace("w1", "p1", "One", 0),
        workspace("w2", "p1", "Two", 1),
      ],
    });
    resetStores(api);
    await useProjectStore.getState().bootstrap();
    await useProjectStore.getState().selectProject("p1");
    render(
      <AppShell
        dialogApi={{ openDirectory: async () => null }}
        workspaceApi={api}
      />,
    );
    expect(useWorkspaceStore.getState().activeWorkspaceId).toBe("w1");
    act(() =>
      useSourcePreviewStore.setState({ active: true, projectId: "p1" }),
    );
    await act(() => useProjectStore.getState().selectWorkspace("p1", "w2"));
    expect(useSourcePreviewStore.getState().active).toBe(false);
  });

  it("persists workspace selection from the chrome create button", async () => {
    const p1 = project("p1", "/a", "w1");
    const w1 = workspace("w1", "p1", "One", 0);
    const api = createMockApi({ projects: [p1], workspaces: [w1] });
    const persistSelection = vi.spyOn(api, "setLastActiveWorkspace");
    resetStores(api);
    useProjectStore.getState().hydrate([p1]);
    useWorkspaceStore.getState().hydrateFromBootstrap([w1]);
    await useProjectStore.getState().selectProject("p1");
    persistSelection.mockClear();

    const user = userEvent.setup();
    const { container } = render(
      <AppShell
        dialogApi={{ openDirectory: async () => null }}
        workspaceApi={api}
      />,
    );

    await user.click(
      within(container).getByRole("button", { name: /new workspace/i }),
    );

    await waitFor(() => {
      expect(persistSelection).toHaveBeenCalledWith("p1", "term-leaf-1");
    });
  });

  it("creates Workspace 1 when project has no workspace", async () => {
    const p1 = project("p1", "/solo", null);
    const api = createMockApi({ projects: [p1], workspaces: [] });
    resetStores(api);
    await useProjectStore.getState().bootstrap();

    await useProjectStore.getState().selectProject("p1");

    expect(useWorkspaceStore.getState().getWorkspace("ws-1")?.name).toBe(
      "Workspace 1",
    );
    expect(useWorkspaceStore.getState().activeWorkspaceId).toBe("ws-1");
  });

  it("collapses and expands the sidebar", async () => {
    const p1 = project("p1", "/a", "w1");
    const w1 = workspace("w1", "p1", "Main", 0);
    const api = createMockApi({ projects: [p1], workspaces: [w1] });
    resetStores(api);
    await useProjectStore.getState().bootstrap();
    await useProjectStore.getState().selectProject("p1");

    const user = userEvent.setup();
    const { container } = render(
      <AppShell
        dialogApi={{ openDirectory: async () => null }}
        workspaceApi={api}
      />,
    );

    expect(
      within(container).getByRole("complementary", { name: "Terminals" }),
    ).toBeVisible();
    await user.click(
      within(container).getByRole("button", { name: /hide sidebar/i }),
    );
    expect(
      within(container).queryByRole("complementary", { name: "Terminals" }),
    ).toBeNull();
    await user.click(
      within(container).getByRole("button", { name: /show sidebar/i }),
    );
    expect(
      within(container).getByRole("complementary", { name: "Terminals" }),
    ).toBeVisible();
  });

  it("opens an accessible dialog to rename a workspace", async () => {
    const p1 = project("p1", "/a", "w1");
    const w1 = workspace("w1", "p1", "Main", 0);
    const api = createMockApi({ projects: [p1], workspaces: [w1] });
    resetStores(api);
    await useProjectStore.getState().bootstrap();
    await useProjectStore.getState().selectProject("p1");

    const user = userEvent.setup();
    const { container } = render(
      <AppShell
        dialogApi={{ openDirectory: async () => null }}
        workspaceApi={api}
      />,
    );

    await user.dblClick(
      within(container).getByRole("button", { name: /^Main/ }),
    );

    const dialog = screen.getByRole("dialog", { name: "Rename workspace" });
    const nameInput = within(dialog).getByLabelText("Workspace name");
    expect(nameInput).toHaveValue("Main");
    await user.clear(nameInput);
    await user.type(nameInput, "Renamed");
    await user.click(
      within(dialog).getByRole("button", { name: "Save" }),
    );

    await waitFor(() => {
      expect(useWorkspaceStore.getState().getWorkspace("w1")?.name).toBe(
        "Renamed",
      );
    });
  });

  it("keeps inactive initialized workspaces mounted but hidden", async () => {
    const p1 = project("p1", "/a", "w1");
    const w1 = workspace("w1", "p1", "One", 0);
    const w2 = workspace("w2", "p1", "Two", 1);
    const api = createMockApi({ projects: [p1], workspaces: [w1, w2] });
    resetStores(api);
    await useProjectStore.getState().bootstrap();
    await useProjectStore.getState().selectProject("p1");
    await useWorkspaceStore.getState().activateWorkspace("w1");
    await useWorkspaceStore.getState().activateWorkspace("w2");
    useWorkspaceStore.setState({ activeWorkspaceId: "w2" });

    const { container } = render(
      <AppShell
        dialogApi={{ openDirectory: async () => null }}
        workspaceApi={api}
      />,
    );

    const nodes = container.querySelectorAll("[data-workspace-id]");
    expect(nodes.length).toBe(2);
    expect(
      container.querySelector('[data-workspace-id="w1"]'),
    ).toHaveAttribute("data-visible", "false");
    expect(
      container.querySelector('[data-workspace-id="w2"]'),
    ).toHaveAttribute("data-visible", "true");
  });

  it("seeds a default terminal leaf for empty workspace root", async () => {
    const p1 = project("p1", "/a", "w1");
    const w1 = workspace("w1", "p1", "Empty", 0);
    const api = createMockApi({ projects: [p1], workspaces: [w1] });
    resetStores(api);
    await useProjectStore.getState().bootstrap();
    await useProjectStore.getState().selectProject("p1");

    const { container } = render(
      <AppShell
        dialogApi={{ openDirectory: async () => null }}
        workspaceApi={api}
      />,
    );

    await waitFor(() => {
      const saved = useWorkspaceStore.getState().getWorkspace("w1");
      expect(saved?.rootJson).toContain("term-leaf-1");
    });
    expect(
      within(container).getByTestId("terminal-term-leaf-1"),
    ).toBeVisible();
  });
});
