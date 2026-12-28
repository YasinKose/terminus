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
import { CloseHost } from "@/app/CloseHost";
import {
  setProjectStoreWorkspaceBridge,
  useProjectStore,
} from "@/features/projects/projectStore";
import { terminalCover, useUiStore } from "@/features/ui/uiStore";
import { gitApi, useGitStore } from "@/features/git/gitStore";
import {
  getDefaultTerminalRuntimeRegistry,
  resetDefaultTerminalRuntimeRegistryForTests,
} from "@/features/terminal/runtime";
import {
  resetClaudeResumeForTests,
  setClaudeApi,
} from "@/features/claude/resume";
import { createTerminalLeaf } from "@/features/panes/model";
import { stateOf } from "@/features/editor/documents";
import { showTab } from "@/features/editor/editorActions";
import { resetJiraStoreForTests, setJiraApi, useJiraStore } from "@/features/jira/jiraStore";
import {
  resetEditorForTests,
  useEditorStore,
} from "@/features/editor/editorStore";
import {
  getWatchedPane,
  resetAttentionForTests,
} from "@/features/notifications/attention";
import {
  goToTerminal,
  shownTerminal,
} from "@/features/notifications/goToTerminal";
import {
  addTerminal,
  hideSession,
  moveSession,
  requestCloseWorkspace,
} from "@/features/sessions/sessionActions";
import {
  resetSessionMemoryForTests,
  setSessionMemoryApi,
  useSessionMemory,
} from "@/features/sessions/sessionMemory";
import * as live from "@/features/terminal/liveSession";
import { useTerminalStore } from "@/features/terminal/terminalStore";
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
import type { EditorApi } from "@/lib/tauri/editor";
import type { GitApi } from "@/lib/tauri/git";
import type { PtyApi } from "@/lib/tauri/pty";
import { tauriSettingsApi } from "@/lib/tauri/settings";
import * as detection from "@/platform/detection";
import {
  resetCloseRequestStoreForTests,
  useCloseRequestStore,
} from "@/stores/closeRequestStore";
import { executeClose, stopWorkspace } from "@/stores/executeClose";
import { fakeClaudeApi } from "@/test/claudeApi";
import { CLAUDE_ID, fakeJiraApi, SITE } from "@/test/jiraApi";
import { stubTerminal } from "@/test/terminalRuntime";
import { openUnsaved, stubEditorApi } from "@/test/unsavedFiles";
import { stubWorkspaceWidth } from "@/test/workspaceWidth";

vi.mock("@/features/terminal/TerminalPane", () => ({
  TerminalPane: ({ sessionId }: { sessionId: string }) => (
    <div data-testid={`terminal-${sessionId}`}>terminal:{sessionId}</div>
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
    panelHoldsWork: false,
    previewed: null,
    jira: null,
    focusedPanes: {},
  });
  resetEditorForTests();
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

  it("asks about a workspace when its X is pressed", async () => {
    const api = createMockApi({
      projects: [project("p1", "/a", "w1")],
      workspaces: [workspace("w1", "p1", "Alpha", 0)],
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
    await userEvent.click(screen.getByTestId("close-workspace-w1"));
    expect(useCloseRequestStore.getState().request).toMatchObject({
      kind: "workspace",
      workspaceId: "w1",
      name: "Alpha",
    });
    act(() => useCloseRequestStore.getState().cancel());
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

  describe("with a file open", () => {
    const read = vi.fn<EditorApi["read"]>();
    /** In the folder of every project. */
    let names: string[];
    const list: EditorApi["list"] = async () => ({
      entries: names.map((name) => ({
        name,
        isFolder: false,
        isIgnored: false,
        opens: true,
      })),
      isCut: false,
    });
    let resizeTo: (width: number) => void;

    beforeEach(() => {
      names = ["README.md"];
      vi.spyOn(tauriSettingsApi, "saveSetting").mockResolvedValue(undefined);
      read.mockReset().mockImplementation(async (_, path) => ({
        path,
        text: `text of ${path}\n`,
        version: "v1",
        stamp: "s1",
        lineEnding: "lf",
        hasBom: false,
        byteSize: 10,
        readOnly: null,
      }));
      const file = {
        path: "src/app.ts",
        status: "modified",
        staged: false,
        unstaged: true,
        untracked: false,
      };
      useGitStore.setState(useGitStore.getInitialState(), true);
      useGitStore.getState().setApi({
        locate: async (input) => {
          const root = input.projectId === "p1" ? "/a" : "/b";
          return {
            root,
            worktrees: [{ root, name: "a", branch: "main", isMain: true }],
            work: null,
            isOfProject: false,
          };
        },
        status: async () => ({
          isRepo: true,
          commitKey: "",
          branch: "main",
          detachedAt: null,
          upstream: null,
          ahead: 0,
          behind: 0,
          files: [file],
          hasConflicts: false,
        }),
        branches: async () => [],
        stashList: async () => [],
      } as Partial<GitApi> as GitApi);
    });

    afterEach(() => {
      vi.unstubAllGlobals();
      vi.restoreAllMocks();
    });

    /** Two projects, the first one with two workspaces, and the Git panel. */
    async function showShell(width: number) {
      resizeTo = stubWorkspaceWidth(width);
      const withTerminal = (ws: WorkspaceRecord, id: string) => ({
        ...ws,
        rootJson: JSON.stringify(createTerminalLeaf(id)),
        activePaneId: id,
      });
      const api = createMockApi({
        projects: [project("p1", "/a", "w1"), project("p2", "/b", "w3")],
        workspaces: [
          withTerminal(workspace("w1", "p1", "One", 0), "t1"),
          withTerminal(workspace("w2", "p1", "Two", 1), "t2"),
          withTerminal(workspace("w3", "p2", "Three", 0), "t3"),
        ],
      });
      resetStores(api);
      useEditorStore
        .getState()
        .setApi({ read, list } as Partial<EditorApi> as EditorApi);
      await useProjectStore.getState().bootstrap();
      await useProjectStore.getState().selectProject("p1");
      useUiStore.getState().setSidePanel("git");
      render(
        <AppShell
          dialogApi={{ openDirectory: async () => null }}
          workspaceApi={api}
        />,
      );
      await screen.findByTitle("src/app.ts");
    }

    /** From the Git panel. */
    async function openFile() {
      await userEvent.click(await screen.findByTitle("src/app.ts"));
      await waitFor(() => expect(code()).not.toBeNull());
    }

    const code = () => document.querySelector(".cm-content");
    const editor = () => screen.queryByRole("region", { name: "Editor" });
    const gitPanel = () =>
      screen.queryByRole("complementary", { name: "Source control" });
    const terminals = () => screen.getByTestId("terminal-t1");
    /** The root of `WorkspaceArea`. */
    const workspaceArea = () =>
      terminals().closest("[data-workspace-id]")!.parentElement!;
    const tabs = () =>
      screen.queryAllByRole("tab").map((tab) => tab.textContent);

    it("opens a Git file beside the terminals", async () => {
      await showShell(1400);
      const area = workspaceArea();
      const terminal = terminals();
      const isUntouched = () => {
        expect(workspaceArea()).toBe(area);
        expect(terminals()).toBe(terminal);
        expect(area.closest("[inert]")).toBeNull();
        expect(area.closest("[aria-hidden=true]")).toBeNull();
        expect(area.closest(".invisible")).toBeNull();
      };

      await openFile();
      expect(read).toHaveBeenCalledExactlyOnceWith(
        { projectId: "p1", root: "/a" },
        "src/app.ts",
      );
      expect(editor()).toBeVisible();
      expect(editor()).toHaveStyle({ width: "568px" });
      expect(gitPanel()).toBeVisible();
      expect(code()).toHaveTextContent("text of src/app.ts");
      expect(code()).toHaveFocus();
      isUntouched();

      const divider = screen.getByRole("separator", {
        name: "Resize the editor",
      });
      const pointer = { pointerId: 1, button: 0 };
      fireEvent.pointerDown(divider, { ...pointer, clientX: 600 });
      fireEvent.pointerMove(divider, { ...pointer, clientX: 500 });
      fireEvent.pointerUp(divider, pointer);
      expect(editor()).toHaveStyle({ width: "668px" });
      isUntouched();

      // Over the terminals, and back again.
      resizeTo(464);
      expect(workspaceArea()).toBe(area);
      resizeTo(1400);
      isUntouched();

      await userEvent.click(
        screen.getByRole("button", { name: "Close the editor" }),
      );
      expect(editor()).toBeNull();
      isUntouched();
    });

    it("covers the terminals only without room", async () => {
      await showShell(464);
      await openFile();
      expect(gitPanel()).toBeNull();
      expect(terminals().closest("[inert]")).not.toBeNull();
      expect(editor()!.closest("[inert]")).toBeNull();
      const shown = code()!;

      // A look at a terminal leaves the file where the user reads.
      act(() => useUiStore.setState({ previewed: "t2" }));
      expect(shown.closest("[inert]")).not.toBeNull();
      expect(document.querySelector("#workspace-main [data-workspace-id]")!
        .closest("[inert]")).toBeNull();
      act(() => useUiStore.setState({ previewed: null }));
      expect(shown.closest("[inert]")).toBeNull();
      expect(code()).toBe(shown);

      await userEvent.click(screen.getByRole("button", { name: /^One/ }));
      await waitFor(() => expect(editor()).toBeNull());
      expect(terminals().closest("[inert]")).toBeNull();
      expect(useEditorStore.getState().tabs).toHaveLength(1);
    });

    it("stays beside a terminal that is only looked at", async () => {
      await showShell(1400);
      await openFile();
      act(() => useUiStore.setState({ previewed: "t2" }));
      expect(editor()!.closest("[inert]")).toBeNull();
      expect(editor()).toBeVisible();
    });

    it("gives way to the terminals of another workspace, wherever it is chosen", async () => {
      await showShell(464);
      await openFile();
      await act(() => useProjectStore.getState().selectWorkspace("p1", "w2"));
      expect(editor()).toBeNull();
      expect(useEditorStore.getState().tabs).toHaveLength(1);
    });

    it("another workspace keeps the tabs, another project has its own", async () => {
      await showShell(1400);
      await openFile();
      expect(tabs()).toEqual(["app.ts"]);

      await userEvent.click(screen.getByRole("button", { name: /^Two/ }));
      await waitFor(() =>
        expect(useWorkspaceStore.getState().activeWorkspaceId).toBe("w2"),
      );
      expect(tabs()).toEqual(["app.ts"]);
      expect(editor()).toBeVisible();

      await userEvent.click(screen.getByTestId("project-row-p2"));
      await waitFor(() => expect(tabs()).toEqual([]));
      expect(editor()).toBeVisible();
      await waitFor(() => expect(useGitStore.getState().root).toBe("/b"));
      await openFile();
      expect(read).toHaveBeenLastCalledWith(
        { projectId: "p2", root: "/b" },
        "src/app.ts",
      );

      await act(() => useProjectStore.getState().selectProject("p1"));
      expect(tabs()).toEqual(["app.ts"]);
      expect(useEditorStore.getState().tabs).toHaveLength(2);
    });

    it("the Git panel gives way at 944 px, and pressing its button hides the editor instead of flickering", async () => {
      await showShell(944);
      const changes: string[] = [];
      const stops = [
        useUiStore.subscribe((now, before) => {
          if (now.sidePanel !== before.sidePanel) {
            changes.push(`panel ${now.sidePanel}`);
          }
        }),
        useEditorStore.subscribe((now, before) => {
          if (now.isOpen !== before.isOpen) changes.push(`open ${now.isOpen}`);
          if (now.covers !== before.covers) {
            changes.push(`covers ${now.covers}`);
          }
        }),
      ];

      await openFile();
      expect(changes).toEqual(["open true", "panel null"]);
      expect(gitPanel()).toBeNull();
      expect(editor()).toHaveStyle({ width: "568px" });
      expect(code()).toHaveFocus();

      changes.length = 0;
      await userEvent.click(
        screen.getByRole("button", { name: "Show git panel" }),
      );
      expect(await screen.findByTitle("src/app.ts")).toBeVisible();
      expect(changes).toEqual(["panel git", "open false"]);
      expect(editor()).toBeNull();

      changes.length = 0;
      await openFile();
      expect(changes).toEqual(["open true", "panel null"]);
      for (const stop of stops) stop();
    });

    it("shows the same worktree in the tree as in the Git panel, whatever is selected", async () => {
      let answer = () => {};
      await showShell(1400);
      await openFile();
      const heading = () => within(editor()!).getByRole("heading");
      expect(heading()).toHaveAttribute("title", "/a");
      const place = { worktrees: [], work: null, isOfProject: false };
      useGitStore.getState().setApi({
        ...gitApi(),
        locate: () =>
          new Promise((resolve) => {
            answer = () => resolve({ ...place, root: "/w/fix" });
          }),
      });
      await act(() => useWorkspaceStore.getState().activateWorkspace("w2"));
      await act(() => new Promise((done) => setTimeout(done, 100)));
      expect(useGitStore.getState().root).toBe("/a");
      expect(heading()).toHaveAttribute("title", "/a");
      await act(async () => answer());
      await waitFor(() =>
        expect(useGitStore.getState().root).toBe("/w/fix"),
      );
      expect(heading()).toHaveAttribute("title", "/w/fix");
    });

    it("keeps a panel in which something was begun, and covers the terminals", async () => {
      await showShell(944);
      await userEvent.click(
        screen.getByRole("button", { name: "Create branch" }),
      );
      await userEvent.type(
        screen.getByRole("textbox", { name: "New branch name" }),
        "fix",
      );
      await openFile();
      expect(gitPanel()).toBeVisible();
      expect(gitPanel()!.closest("[inert]")).toBeNull();
      expect(terminals().closest("[inert]")).not.toBeNull();
      // Over the terminals only, not over the panel beside them.
      expect(editor()!.parentElement).not.toContainElement(gitPanel());
    });

    describe("and the keyboard", () => {
      beforeEach(() => {
        vi.spyOn(detection, "detectDesktopPlatform").mockReturnValue("macos");
        // As a browser does it: nothing behind the editor gets the keyboard.
        const focus = () => {
          if (terminals().closest("[inert]")) return;
          terminals().tabIndex = -1;
          terminals().focus();
        };
        stubTerminal("t1", focus);
        resetCloseRequestStoreForTests();
      });
      afterEach(() => resetDefaultTerminalRuntimeRegistryForTests());

      const keys = (text: string) => userEvent.keyboard(text);
      const toggle = "{Meta>}e{/Meta}";
      const palette = () =>
        screen.findByRole("textbox", { name: "Search commands" });
      const hasTerminal = () => waitFor(() => expect(terminals()).toHaveFocus());
      const hasCode = () => waitFor(() => expect(code()).toHaveFocus());
      const hasTree = () =>
        waitFor(() =>
          expect(
            screen.getByRole("treeitem", { name: "README.md" }),
          ).toHaveFocus(),
        );

      it.each([
        ["beside the terminals", 1400],
        ["over the terminals", 464],
      ])("follow the shortcut %s", async (_, width) => {
        await showShell(width);
        await openFile();
        await hasCode();
        await keys(toggle);
        expect(editor()).toBeNull();
        expect(terminals()).toHaveFocus();
        await keys(toggle);
        await hasCode();
        expect(tabs()).toEqual(["app.ts"]);
      });

      it.each([
        ["beside the terminals", 1400],
        ["over the terminals", 464],
      ])("follow the palette %s", async (_, width) => {
        await showShell(width);
        await openFile();
        await hasCode();
        for (const gets of [hasTerminal, hasCode]) {
          await keys("{Meta>}k{/Meta}");
          await userEvent.type(await palette(), "toggle editor{Enter}");
          await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
          await gets();
        }
        expect(tabs()).toEqual(["app.ts"]);
      });

      it("come back to where they were after the palette", async () => {
        await showShell(1400);
        await openFile();
        await hasCode();
        await keys("{Meta>}k{/Meta}");
        await palette();
        await keys("{Escape}");
        await hasCode();
        act(() => {
          terminals().tabIndex = -1;
          terminals().focus();
        });
        await keys("{Meta>}k{/Meta}");
        await palette();
        await keys("{Escape}");
        await hasTerminal();
      });

      it("go through the terminals from the code, or back to it", async () => {
        await showShell(1400);
        useTerminalStore.getState().ensureSession("t1", "p1");
        useTerminalStore.getState().ensureSession("t2", "p1");
        await openFile();
        await hasCode();
        await keys("{Control>}{Tab}{Escape}{/Control}");
        await hasCode();
        expect(code()).toHaveTextContent(/^text of src\/app.ts$/);
        await keys("{Control>}{Tab}{/Control}");
        await waitFor(() =>
          expect(useWorkspaceStore.getState().activeWorkspaceId).toBe("w2"),
        );
      });

      const closing = () => useCloseRequestStore.getState().request;

      it.each([
        ["beside the terminals", 1400],
        ["over the terminals", 464],
      ])("close the file, then the area with the tree %s, then the terminal", async (_, width) => {
        await showShell(width);
        await openFile();
        await hasCode();
        await keys("{Meta>}w{/Meta}");
        expect(tabs()).toEqual([]);
        await hasTree();
        // Also after a look at something else.
        await keys("{Meta>}k{/Meta}");
        await palette();
        await keys("{Escape}");
        await hasTree();

        await keys("{Meta>}w{/Meta}");
        expect(editor()).toBeNull();
        expect(terminals()).toHaveFocus();
        expect(closing()).toBeNull();
        await keys("{Meta>}w{/Meta}");
        expect(closing()).toMatchObject({ kind: "terminal", sessionId: "t1" });
      });

      it.each([
        ["the first file", false],
        ["another file", true],
      ])("close %s while it is still read, never a terminal", async (_, hasOne) => {
        await showShell(1400);
        if (hasOne) {
          await act(() =>
            useEditorStore
              .getState()
              .openFile({ projectId: "p1", root: "/a" }, "b.ts"),
          );
        }
        act(() => {
          terminals().tabIndex = -1;
          terminals().focus();
        });
        read.mockReturnValue(new Promise(() => {}));
        // As WebKit does it: the row does not get the keyboard.
        act(() => terminals().blur());
        fireEvent.click(screen.getByTitle("src/app.ts"));
        expect(tabs()).toContain("app.ts");
        // Nothing that is typed until then goes to the row, or to nobody.
        if (hasOne) expect(editor()).toHaveFocus();
        await keys("{Meta>}w{/Meta}");
        expect(tabs()).toEqual(hasOne ? ["b.ts"] : []);
        await (hasOne ? hasCode() : hasTree());
        expect(closing()).toBeNull();
      });

      /** The file of the Git panel is a picture, or cannot be read. */
      const withoutCode = {
        "is a picture": () =>
          read.mockImplementation(async (_, path) => ({
            path,
            text: "",
            version: "v1",
            stamp: "s1",
            lineEnding: "lf",
            hasBom: false,
            byteSize: 10,
            readOnly: "notText",
          })),
        "cannot be read": () => read.mockRejectedValue(new Error("gone")),
      };

      it.each(Object.entries(withoutCode))(
        "stay in the area when the file %s",
        async (_, prepare) => {
          prepare();
          await showShell(1400);
          await userEvent.click(screen.getByTitle("src/app.ts"));
          await waitFor(() => expect(editor()).toHaveFocus());
          await keys(toggle);
          expect(terminals()).toHaveFocus();
          await keys(toggle);
          expect(editor()).toHaveFocus();
          await keys("{Meta>}k{/Meta}");
          await palette();
          await keys("{Escape}");
          await waitFor(() => expect(editor()).toHaveFocus());
          await keys("{Meta>}w{/Meta}");
          expect(tabs()).toEqual([]);
          await hasTree();
          expect(closing()).toBeNull();
        },
      );

      it("type no letter of a shortcut that is still held down into the terminal", async () => {
        await showShell(1400);
        await openFile();
        await hasCode();
        const seen = vi.fn();
        terminals().addEventListener("keydown", seen);
        const press = { key: "e", code: "KeyE" };
        fireEvent.keyDown(code()!, { ...press, metaKey: true });
        expect(terminals()).toHaveFocus();
        fireEvent.keyUp(terminals(), { key: "Meta" });
        const rest = { ...press, repeat: true };
        expect(fireEvent.keyDown(terminals(), rest)).toBe(false);
        expect(seen).not.toHaveBeenCalled();
      });

      it("come back to the code after the settings that a click opened", async () => {
        await showShell(1400);
        await openFile();
        await hasCode();
        // As WebKit does it: a click takes them, and the button does not get them.
        act(() => (code() as HTMLElement).blur());
        fireEvent.click(screen.getByRole("button", { name: /settings/i }));
        await screen.findByRole("dialog");
        await keys("{Escape}");
        await hasCode();
      });

      it.each([
        ["beside the terminals", 1400],
        ["over the terminals", 464],
      ])("go to the tree of an area without a file %s, and stay there", async (_, width) => {
        await showShell(width);
        act(() => {
          terminals().tabIndex = -1;
          terminals().focus();
        });
        let seen: string[] = [];
        terminals().addEventListener("keydown", ({ key }) => seen.push(key));
        for (const _again of [1, 2]) {
          seen = [];
          await keys(toggle);
          await hasTree();
          await keys("rm x{ArrowDown}{ArrowLeft}{Escape}");
          await hasTree();
          await keys(toggle);
          expect(editor()).toBeNull();
          expect(terminals()).toHaveFocus();
          // With it, the shortcut begins that opens the area.
          expect(seen).toEqual(["Meta"]);
        }
        expect(closing()).toBeNull();
      });

      it("mean the chosen file while the tree has them, never a terminal", async () => {
        await showShell(1400);
        await openFile();
        await hasCode();
        const row = await screen.findByRole("treeitem", { name: "README.md" });
        act(() => row.focus());
        await keys("{Meta>}w{/Meta}");
        expect(tabs()).toEqual([]);
        await hasTree();
        // Also when the row has lost them to nobody.
        act(() => row.blur());
        await keys("{Meta>}w{/Meta}");
        expect(editor()).toBeNull();
        expect(closing()).toBeNull();
      });

      describe("after the file of their row is gone from the disk", () => {
        const row = (name: string) => screen.getByRole("treeitem", { name });
        const toTerminal = () => {
          terminals().tabIndex = -1;
          terminals().focus();
        };
        /** The row leaves the page while `lose` has happened to it. */
        async function loseRow(lose: () => void | Promise<void>) {
          await showShell(1400);
          await openFile();
          await hasCode();
          await screen.findByRole("treeitem", { name: "README.md" });
          act(() => row("README.md").focus());
          await act(async () => lose());
          names = ["other.md"];
          act(() => void window.dispatchEvent(new Event("focus")));
          // Also behind a dialog.
          await screen.findByRole("treeitem", {
            name: "other.md",
            hidden: true,
          });
          await act(() => new Promise((done) => setTimeout(done, 5)));
        }

        it.each([
          // As WebKit does it with a click on a button.
          ["nobody had them any more", () => row("README.md").blur()],
          // The browser tells the row so, but it stays the active element.
          [
            "only another window had the focus",
            () => void fireEvent.blur(row("README.md")),
          ],
        ])("mean the tree, not a terminal, when %s", async (_, lose) => {
          await loseRow(lose);
          expect(row("other.md")).toHaveFocus();
          await keys("{Meta>}w{/Meta}");
          expect(closing()).toBeNull();
          expect(tabs()).toEqual([]);
        });

        it.each([
          ["has them", toTerminal],
          [
            "had them later, and lost them as well",
            () => {
              toTerminal();
              terminals().blur();
            },
          ],
        ])("stay with a terminal that %s", async (_, lose) => {
          await loseRow(lose);
          expect(editor()).not.toContainElement(
            document.activeElement as HTMLElement,
          );
          await keys("{Meta>}w{/Meta}");
          expect(closing()).toMatchObject({ kind: "terminal", sessionId: "t1" });
          expect(tabs()).toEqual(["app.ts"]);
        });

        it("stay with a dialog, and come back to the tree", async () => {
          await loseRow(async () => {
            await keys("{Meta>}k{/Meta}");
            await palette();
          });
          expect(await palette()).toHaveFocus();
          await keys("{Escape}");
          await waitFor(() => expect(row("other.md")).toHaveFocus());
        });
      });

      it("go to the terminal on the left of the code, and back", async () => {
        await showShell(1400);
        await openFile();
        await hasCode();
        await keys("{Meta>}{Alt>}{ArrowLeft}{/Alt}{/Meta}");
        expect(terminals()).toHaveFocus();
        await keys("{Meta>}{Alt>}{ArrowRight}{/Alt}{/Meta}");
        expect(code()).toHaveFocus();
        for (const [name, gets] of [
          ["focus pane on the left", hasTerminal],
          ["focus pane on the right", hasCode],
        ] as const) {
          await keys("{Meta>}k{/Meta}");
          await userEvent.type(await palette(), `${name}{Enter}`);
          await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
          await gets();
        }
        expect(editor()).toBeVisible();
      });

      it("still mean the file, or the terminal, after a click that took the keyboard", async () => {
        await showShell(1400);
        await openFile();
        await hasCode();
        const main = document.getElementById("workspace-main")!;
        // A click on a button does either in WebKit.
        const clicks = [
          () => (document.activeElement as HTMLElement).blur(),
          () => main.focus(),
        ];
        for (const click of clicks) {
          act(() => {
            terminals().tabIndex = -1;
            terminals().focus();
          });
          act(click);
          await keys("{Meta>}w{/Meta}");
          expect(closing()).toMatchObject({ kind: "terminal", sessionId: "t1" });
          expect(tabs()).toEqual(["app.ts"]);
          act(() => useCloseRequestStore.getState().clear());
          await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

          await userEvent.click(screen.getByRole("tab", { name: "app.ts" }));
          await hasCode();
          act(click);
          await keys("{Meta>}w{/Meta}");
          expect(tabs()).toEqual([]);
          expect(closing()).toBeNull();
          await openFile();
        }
      });

      it("go to a terminal with a click beside its text", async () => {
        await showShell(1400);
        await openFile();
        await hasCode();
        // The mock has nothing of xterm, so this is the part around it. The
        // right button is for the menu.
        expect(fireEvent.mouseDown(terminals(), { button: 2 })).toBe(true);
        expect(code()).toHaveFocus();
        expect(fireEvent.mouseDown(terminals())).toBe(false);
        expect(terminals()).toHaveFocus();

        // A button of it gets nothing in WebKit, but the terminal is meant.
        await userEvent.click(screen.getByRole("tab", { name: "app.ts" }));
        await hasCode();
        const pane = screen.getByTestId("pane-leaf-t1");
        const [button] = within(pane).getAllByRole("button");
        expect(fireEvent.mouseDown(button!)).toBe(true);
        act(() => (code() as HTMLElement).blur());
        await keys("{Meta>}w{/Meta}");
        expect(tabs()).toEqual(["app.ts"]);
        expect(closing()).toMatchObject({ kind: "terminal", sessionId: "t1" });
      });

      describe("after the question about text that is not saved", () => {
        const question = () => screen.findByTestId("unsaved-dialog");
        const press = async (name: string) => {
          await question();
          await userEvent.click(screen.getByRole("button", { name }));
          await waitFor(() =>
            expect(screen.queryByRole("alertdialog")).toBeNull(),
          );
          // The hand-over after a dialog comes later, and changes nothing.
          await act(() => new Promise((done) => setTimeout(done, 10)));
        };

        async function showUnsaved(width: number, ...paths: string[]) {
          await showShell(width);
          render(<CloseHost />);
          stubEditorApi({ list });
          // In a folder that is not the one of the tree.
          await act(() => openUnsaved("p1", ...paths));
          await waitFor(() => expect(code()).not.toBeNull());
          await userEvent.click(screen.getAllByRole("tab").at(-1)!);
          await hasCode();
        }

        it.each([
          ["beside the terminals", 1400],
          ["over the terminals", 464],
        ])("go to the next file, then to the tree in the area %s", async (_, width) => {
          await showUnsaved(width, "a.ts", "b.ts");
          await keys("{Meta>}w{/Meta}");
          expect(screen.getByRole("alertdialog")).toHaveAccessibleName(
            "Save b.ts?",
          );
          await press("Cancel");
          expect(tabs()).toHaveLength(2);
          expect(code()).toHaveFocus();

          await keys("{Meta>}w{/Meta}");
          await press("Discard");
          expect(tabs()).toEqual(["a.ts, p1, not saved"]);
          expect(code()).toHaveFocus();
          expect(code()).toHaveTextContent(/^text of a.tsmine$/);

          await keys("{Meta>}w{/Meta}");
          await press("Discard");
          expect(tabs()).toEqual([]);
          await hasTree();
          expect(closing()).toBeNull();
          await keys("{Meta>}w{/Meta}");
          expect(editor()).toBeNull();
          expect(terminals()).toHaveFocus();
        });

        it("go to the next file from the palette as well", async () => {
          await showUnsaved(1400, "a.ts", "b.ts");
          await keys("{Meta>}k{/Meta}");
          await userEvent.type(await palette(), "close pane{Enter}");
          await press("Discard");
          expect(tabs()).toEqual(["a.ts, p1, not saved"]);
          expect(code()).toHaveFocus();
        });

        it("go to the next tab after Delete, then to the tree", async () => {
          await showUnsaved(1400, "a.ts", "b.ts");
          act(() => screen.getByRole("tab", { name: /^b/ }).focus());
          await keys("{Delete}");
          await press("Discard");
          expect(screen.getByRole("tab", { name: /^a/ })).toHaveFocus();
          await keys("{Delete}");
          await press("Discard");
          await hasTree();
        });

        it("go on from the button of the tab, or stay in the terminal", async () => {
          await showUnsaved(1400, "a.ts", "b.ts");
          const close = (name: string) =>
            screen.getByRole("button", { name: `Close ${name}` });
          act(() => close("b.ts").focus());
          await keys("{Enter}");
          await press("Discard");
          expect(code()).toHaveFocus();

          act(() => {
            terminals().tabIndex = -1;
            terminals().focus();
          });
          await userEvent.click(close("a.ts"));
          await press("Discard");
          expect(tabs()).toEqual([]);
          expect(terminals()).toHaveFocus();
        });

        it("go to the file that could not be saved, in another project", async () => {
          await showUnsaved(464, "a.ts");
          await act(() => useProjectStore.getState().selectProject("p2"));
          act(() => useEditorStore.getState().setOpen(false));
          stubEditorApi({ list, write: async () => ({ kind: "deleted" }) });
          act(() =>
            useCloseRequestStore.getState().requestClose({
              kind: "application",
              terminalIds: [],
              projectCount: 2,
              workspaceCount: 3,
            }),
          );
          await press("Save");
          expect(closing()).toBeNull();
          expect(useProjectStore.getState().activeProjectId).toBe("p1");
          expect(tabs()).toEqual(["a.ts, p1, not saved"]);
          expect(code()).toHaveFocus();
        });
      });

      it("close the file from the palette, and stay in the area with the tree", async () => {
        await showShell(1400);
        await openFile();
        await hasCode();
        await keys("{Meta>}k{/Meta}");
        await userEvent.type(await palette(), "close pane{Enter}");
        expect(tabs()).toEqual([]);
        await hasTree();
        expect(closing()).toBeNull();
      });

      it("type nothing with the Enter that opened the file", async () => {
        await showShell(1400);
        const file = screen.getByTitle("src/app.ts").closest("button")!;
        act(() => file.focus());
        await keys("{Enter>}");
        await hasCode();
        const enter = { key: "Enter", code: "Enter" };
        fireEvent.keyDown(code()!, { ...enter, repeat: true });
        const [tab] = useEditorStore.getState().tabs;
        const lines = () => stateOf(tab!.id)?.doc.lines;
        expect(lines()).toBe(2);
        await keys("{/Enter}");
        fireEvent.keyDown(code()!, enter);
        fireEvent.keyDown(code()!, { ...enter, repeat: true });
        expect(lines()).toBe(4);
      });
    });

    describe("behind Jira", () => {
      let api: ReturnType<typeof fakeJiraApi>;

      beforeEach(() => {
        vi.spyOn(detection, "detectDesktopPlatform").mockReturnValue("macos");
        resetAttentionForTests();
        resetCloseRequestStoreForTests();
        resetJiraStoreForTests();
        api = fakeJiraApi();
        setJiraApi(api);
        for (const id of ["t1", "t2"]) {
          stubTerminal(id, () => undefined);
          const runtime = getDefaultTerminalRuntimeRegistry().get(id)!;
          // As a browser does it: nothing behind something gets the keyboard.
          runtime.focus = () => {
            const pane = screen.queryByTestId(`terminal-${id}`);
            if (!pane || pane.closest("[inert]")) return;
            pane.tabIndex = -1;
            pane.focus();
          };
        }
      });
      afterEach(() => {
        resetDefaultTerminalRuntimeRegistryForTests();
        useTerminalStore.setState({ sessions: {} });
        resetJiraStoreForTests();
      });

      const ui = () => useUiStore.getState();
      const closing = () => useCloseRequestStore.getState().request;
      const keys = (text: string) => userEvent.keyboard(text);
      const jira = () =>
        document.querySelector<HTMLElement>("[data-jira]");
      const issue = (key: string) =>
        jira()?.querySelector<HTMLElement>(`[data-issue="${key}"]`) ?? null;
      const search = () =>
        screen.getByRole<HTMLInputElement>("textbox", { name: "Search issues" });
      const focusTerminal = () =>
        act(() => {
          terminals().tabIndex = -1;
          terminals().focus();
        });
      const isCovered = (element: Element) =>
        element.closest("[inert]") !== null &&
        element.closest("[aria-hidden=true]") !== null &&
        element.closest(".invisible.pointer-events-none") !== null;
      const isInSight = (element: Element) =>
        element.closest("[inert], [aria-hidden=true], .invisible") === null;
      const settle = () =>
        act(() => new Promise((done) => setTimeout(done, 10)));

      async function openJira(key?: string) {
        act(() => ui().openJira(key ? { site: SITE, key } : undefined));
        await waitFor(() => expect(issue("ABC-1")).not.toBeNull());
      }

      it.each([
        ["with room for all", 1400],
        ["with the editor over the terminals", 464],
      ])("Jira preserves the mounted workbench %s", async (_, width) => {
        await showShell(width);
        stubEditorApi({ list });
        let tabId = "";
        await act(async () => {
          [tabId = ""] = await openUnsaved("p1", "a.ts");
        });
        await waitFor(() => expect(code()).not.toBeNull());
        const pane = terminals();
        const area = workspaceArea();
        const main = document.getElementById("workspace-main");
        const [shownEditor, shownCode, shownPanel] = [
          editor()!,
          code()!,
          gitPanel(),
        ];
        const draft = stateOf(tabId);
        const isWide = width === 1400;
        expect(isInSight(pane)).toBe(isWide);
        // There is no room for the panel beside an editor over the terminals.
        expect(shownPanel !== null).toBe(isWide);

        await openJira();

        expect(terminalCover()).toBe("jira");
        const parts = [pane, shownEditor, shownCode];
        for (const part of shownPanel ? [...parts, shownPanel] : parts) {
          expect(isCovered(part)).toBe(true);
        }
        expect(isInSight(jira()!)).toBe(true);
        expect(getWatchedPane()).toBeNull();
        expect(shownTerminal()).toBeNull();
        // The list of projects and terminals stays.
        expect(
          isInSight(screen.getByRole("complementary", { name: "Terminals" })),
        ).toBe(true);

        act(() => ui().closeJira());

        expect(jira()).toBeNull();
        expect(terminals()).toBe(pane);
        expect(workspaceArea()).toBe(area);
        expect(document.getElementById("workspace-main")).toBe(main);
        expect(editor()).toBe(shownEditor);
        expect(code()).toBe(shownCode);
        expect(gitPanel()).toBe(shownPanel);
        expect(stateOf(tabId)).toBe(draft);
        expect(tabs()).toEqual(["a.ts, p1, not saved"]);
        expect(isInSight(pane)).toBe(isWide);
        expect(isInSight(shownEditor)).toBe(true);
        expect(terminalCover()).toBe(isWide ? null : "editor");
        expect(closing()).toBeNull();
        // Jira is asked nothing any more.
        const asked = api.check.mock.calls.length;
        act(() => void window.dispatchEvent(new Event("focus")));
        expect(api.check).toHaveBeenCalledTimes(asked);
      });

      it("a smaller window arranges what is behind it as always", async () => {
        await showShell(1400);
        await userEvent.click(
          screen.getByRole("button", { name: "Create branch" }),
        );
        await userEvent.type(
          screen.getByRole("textbox", { name: "New branch name" }),
          "fix",
        );
        await openFile();
        const [pane, panel, shown] = [terminals(), gitPanel(), code()];
        await openJira();

        resizeTo(944);

        expect(terminalCover()).toBe("jira");
        expect(isInSight(jira()!)).toBe(true);
        act(() => ui().closeJira());
        expect(terminalCover()).toBe("editor");
        expect(terminals()).toBe(pane);
        expect(isCovered(pane)).toBe(true);
        expect(gitPanel()).toBe(panel);
        expect(isInSight(panel!)).toBe(true);
        expect(
          screen.getByRole("textbox", { name: "New branch name" }),
        ).toHaveValue("fix");
        expect(code()).toBe(shown);
      });

      it("zen mode and a maximized terminal stay as they are", async () => {
        await showShell(1400);
        act(() => {
          ui().setFocusedPane("w1", "t1");
          useSettingsStore.setState({ zenMode: true });
        });
        const list = () =>
          screen.queryByRole("complementary", { name: "Terminals" });
        expect(list()).toBeNull();
        await openJira();
        expect(list()).toBeNull();
        const view = jira();
        act(() => useSettingsStore.setState({ zenMode: false }));
        expect(list()).not.toBeNull();
        expect(jira()).toBe(view);
        act(() => ui().closeJira());
        expect(ui().focusedPanes.w1).toBe("t1");
      });

      describe("preview returns or commits", () => {
        async function look(width: number) {
          await showShell(width);
          useTerminalStore.getState().ensureSession("t1", "p1");
          useTerminalStore.getState().ensureSession("t2", "p1");
          await openFile();
          await openJira("ABC-2");
          await userEvent.type(search(), "abc");
          const view = jira()!;
          act(() => ui().setPreviewed("t2"));
          expect(terminalCover()).toBeNull();
          expect(isInSight(await screen.findByTestId("terminal-t2"))).toBe(true);
          expect(isCovered(view)).toBe(true);
          return view;
        }

        it("comes back as it was", async () => {
          const view = await look(464);
          // Behind it, no key is for Jira.
          act(() => (document.activeElement as HTMLElement).blur());
          await keys("{Escape}");
          expect(ui().jira).not.toBeNull();

          act(() => ui().setPreviewed(null));

          expect(jira()).toBe(view);
          expect(isInSight(view)).toBe(true);
          expect(terminalCover()).toBe("jira");
          expect(useJiraStore.getState().selected).toBe("ABC-2");
          expect(search()).toHaveValue("abc");
          expect(useWorkspaceStore.getState().activeWorkspaceId).toBe("w1");
          expect(isCovered(terminals())).toBe(true);
          expect(isCovered(code()!)).toBe(true);
        });

        it.each([1400, 464])("goes to the terminal at %i px", async (width) => {
          await look(width);
          act(() => goToTerminal("t2"));
          await waitFor(() => {
            expect(useWorkspaceStore.getState().activeWorkspaceId).toBe("w2");
            expect(ui().previewed).toBeNull();
          });
          expect(ui().jira).toBeNull();
          expect(jira()).toBeNull();
          expect(isInSight(screen.getByTestId("terminal-t2"))).toBe(true);
          expect(screen.getByTestId("terminal-t2")).toHaveFocus();
          expect(shownTerminal()).toBe("t2");
          expect(editor() === null).toBe(width === 464);
        });

        it("stays when the terminal is gone by then, with the keyboard where it was", async () => {
          await look(1400);
          // As a browser does it with what is behind something.
          act(() => (document.activeElement as HTMLElement).blur());
          act(() => goToTerminal("closed"));
          await waitFor(() => expect(ui().previewed).toBeNull());
          expect(terminalCover()).toBe("jira");
          expect(search()).toHaveFocus();
        });

        it("leaves the keyboard to what has got it meanwhile", async () => {
          await look(1400);
          const other = screen.getByTestId("titlebar-toggle-sidebar");
          act(() => other.focus());
          act(() => goToTerminal("closed"));
          await waitFor(() => expect(ui().previewed).toBeNull());
          expect(other).toHaveFocus();
        });

        it("Control and Tab lead to the terminal from which one came", async () => {
          await showShell(1400);
          useTerminalStore.getState().ensureSession("t1", "p1");
          focusTerminal();
          await openJira();
          await keys("{Control>}{Tab}{Escape}{/Control}");
          await settle();
          expect(terminalCover()).toBe("jira");
          expect(jira()).toContainElement(
            document.activeElement as HTMLElement,
          );
          await keys("{Control>}{Tab}{/Control}");
          await waitFor(() => expect(ui().jira).toBeNull());
          await waitFor(() => expect(terminals()).toHaveFocus());
        });
      });

      describe("what is chosen comes in sight", () => {
        const palette = () =>
          screen.findByRole("textbox", { name: "Search commands" });
        const choose = async (name: string) => {
          fireEvent.keyDown(window, { key: "k", metaKey: true });
          await userEvent.type(await palette(), `${name}{Enter}`);
          await waitFor(() =>
            expect(screen.queryByRole("dialog")).toBeNull(),
          );
        };

        it.each([
          ["the row of its terminal", () => screen.getByTestId("session-row-t1")],
          ["its workspace", () => screen.getByRole("button", { name: /^One/ })],
          ["its project", () => screen.getByTestId("project-row-p1")],
        ])("also with %s, though it was selected", async (_, button) => {
          await showShell(464);
          await openFile();
          await openJira();
          await userEvent.click(button());
          await waitFor(() => expect(terminalCover()).toBeNull());
          expect(jira()).toBeNull();
          expect(editor()).toBeNull();
          await waitFor(() => expect(terminals()).toHaveFocus());
        });

        it("with another workspace, with its keyboard", async () => {
          await showShell(1400);
          await openJira();
          await userEvent.click(screen.getByRole("button", { name: /^Two/ }));
          await waitFor(() =>
            expect(screen.getByTestId("terminal-t2")).toHaveFocus(),
          );
          expect(ui().jira).toBeNull();
        });

        it.each(["Workspace: One", "Workspace: Two"])(
          "from the palette: %s",
          async (name) => {
            await showShell(1400);
            await openJira();
            await choose(name);
            await waitFor(() => expect(ui().jira).toBeNull());
            const id = name.endsWith("One") ? "t1" : "t2";
            await waitFor(() =>
              expect(screen.getByTestId(`terminal-${id}`)).toHaveFocus(),
            );
          },
        );

        it("when something else selects a workspace", async () => {
          await showShell(1400);
          await openJira();
          await act(() =>
            useProjectStore.getState().selectWorkspace("p1", "w2"),
          );
          expect(ui().jira).toBeNull();
          await waitFor(() =>
            expect(screen.getByTestId("terminal-t2")).toHaveFocus(),
          );
        });

        it("a new terminal, from Jira or from the title bar", async () => {
          await showShell(1400);
          await openJira();
          await act(() => addTerminal("w1"));
          expect(ui().jira).toBeNull();
          expect(
            isInSight(await screen.findByTestId("terminal-term-leaf-1")),
          ).toBe(true);
        });

        it.each([
          ["over the terminals", 464],
          ["beside them", 1400],
        ])("the editor %s, though it was open", async (_, width) => {
          await showShell(width);
          await openFile();
          const shown = editor();
          await openJira();
          await userEvent.click(screen.getByTestId("titlebar-editor"));
          expect(ui().jira).toBeNull();
          expect(editor()).toBe(shown);
          expect(isInSight(shown!)).toBe(true);
          await waitFor(() => expect(code()).toHaveFocus());
        });

        it("an editor that was closed", async () => {
          await showShell(1400);
          await openJira();
          await userEvent.click(screen.getByTestId("titlebar-editor"));
          expect(ui().jira).toBeNull();
          await waitFor(() => expect(isInSight(editor()!)).toBe(true));
          await waitFor(() =>
            expect(editor()).toContainElement(
              document.activeElement as HTMLElement,
            ),
          );
        });

        it("a file that is asked for by name", async () => {
          await showShell(464);
          stubEditorApi({ list });
          let tabId = "";
          await act(async () => {
            [tabId = ""] = await openUnsaved("p1", "a.ts");
          });
          await openJira();
          await act(() => showTab(tabId));
          expect(ui().jira).toBeNull();
          expect(isInSight(editor()!)).toBe(true);
          await waitFor(() => expect(code()).toHaveFocus());
        });

        it("a panel, though it was open, and the keyboard stays with the terminal", async () => {
          await showShell(1400);
          const panel = gitPanel()!;
          focusTerminal();
          await openJira();
          expect(isCovered(panel)).toBe(true);
          await userEvent.click(
            screen.getByRole("button", { name: "Show git panel" }),
          );
          expect(ui()).toMatchObject({ jira: null, sidePanel: "git" });
          expect(gitPanel()).toBe(panel);
          expect(isInSight(panel)).toBe(true);
          expect(terminals()).toHaveFocus();
        });
      });

      describe("the issue of a terminal", () => {
        const memory = () => useSessionMemory.getState();
        const link = { site: SITE, key: "ABC-9", title: "Refund twice" };
        const chip = () =>
          screen.queryByRole("button", {
            name: "Open the issue: ABC-9 Refund twice",
          });
        const detail = () =>
          within(screen.getByRole("complementary", { name: /^ABC-/ }));

        beforeEach(() => {
          resetSessionMemoryForTests();
          setSessionMemoryApi({ saveSetting: async () => undefined });
          setClaudeApi(fakeClaudeApi());
        });
        afterEach(() => {
          vi.restoreAllMocks();
          resetClaudeResumeForTests();
          resetSessionMemoryForTests();
          useUiStore.setState({ keptEmpty: {} });
        });

        it("is there after a restart, and leads to it and back", async () => {
          await showShell(1400);
          act(() =>
            memory().hydrate(
              { t1: { title: "Refunds", jira: link }, gone: { jira: link } },
              new Set(["t1", "t2", "t3"]),
            ),
          );
          expect(chip()).toBeVisible();
          focusTerminal();
          await settle();
          expect(api.check).not.toHaveBeenCalled();

          await userEvent.click(chip()!);

          // No list has it.
          await waitFor(() => expect(issue("ABC-1")).not.toBeNull());
          expect(issue("ABC-9")).toBeNull();
          expect(useJiraStore.getState().selected).toBe("ABC-9");
          expect(
            await screen.findByText("Description of ABC-9"),
          ).toBeVisible();
          const work = within(
            detail().getByRole("region", { name: "Terminal of this issue" }),
          );
          expect(work.getByText("Refunds")).toBeVisible();
          expect(work.getByText("Not started yet")).toBeVisible();

          await userEvent.click(
            work.getByRole("button", { name: "Go to terminal" }),
          );
          await waitFor(() => expect(ui().jira).toBeNull());
          expect(isInSight(terminals())).toBe(true);
          await waitFor(() => expect(terminals()).toHaveFocus());
        });

        it("goes with it to another workspace, and is free once it is closed", async () => {
          await showShell(1400);
          act(() => void memory().linkIssue("t1", link, null));
          await act(() => moveSession("t1", "w2"));
          expect(memory().entries.t1?.jira).toEqual(link);
          await act(() => goToTerminal("t1"));
          expect(chip()).toBeVisible();
          await act(() => hideSession("t1"));
          expect(memory().entries.t1?.jira).toEqual(link);

          await act(() =>
            executeClose(
              {
                kind: "terminal",
                sessionId: "t1",
                workspaceId: "w2",
                projectId: "p1",
                title: "",
              },
              { ptyApi: { closePty: async () => undefined } as never },
            ),
          );
          expect(memory().entries.t1).toBeUndefined();
        });

        it("comes with a start that is confirmed when Jira is long gone", async () => {
          await showShell(1400);
          // The new terminal, and what holds it and the one beside it.
          const ids = ["new", "split"];
          vi.stubGlobal("crypto", { randomUUID: () => ids.shift() });
          vi.spyOn(live, "findLiveSession").mockReturnValue({
            launches: () => 1,
            shell: () => 7,
          } as Partial<live.LiveSession> as live.LiveSession);
          let answer = (_claude: string) => undefined as void;
          api.start.mockImplementationOnce(
            () => new Promise((resolve) => (answer = resolve)),
          );
          useSettingsStore.setState({ jiraFolders: { [`${SITE}/ABC`]: "p1" } });
          await openJira("ABC-1");
          const start = await screen.findByRole("button", { name: /^Start/ });
          await userEvent.click(start);

          // Its terminal is in front at once, as Claude can ask something there.
          const added = await screen.findByTestId("terminal-new");
          expect(isInSight(added)).toBe(true);
          expect(ui().jira).toBeNull();
          act(() => {
            const terminal = useTerminalStore.getState();
            terminal.ensureSession("new", "p1");
            terminal.markRunning("new");
          });
          await waitFor(() => expect(api.start).toHaveBeenCalledTimes(1));

          await openJira("ABC-1");
          expect(detail().getByText("Claude is starting")).toBeVisible();
          expect(screen.queryByRole("button", { name: /^Start/ })).toBeNull();
          act(() => ui().closeJira());
          const asked = [api.check, api.list, api.issue].map(
            ({ mock }) => mock.calls.length,
          );

          await act(async () => answer(CLAUDE_ID));

          expect(memory().entries.new?.jira).toEqual({
            site: SITE,
            key: "ABC-1",
            title: "Title of ABC-1",
          });
          expect(
            screen.getByRole("button", {
              name: "Open the issue: ABC-1 Title of ABC-1",
            }),
          ).toBeVisible();
          expect(
            [api.check, api.list, api.issue].map(({ mock }) => mock.calls.length),
          ).toEqual(asked);
        });
      });

      describe("its button, command, and shortcut", () => {
        const button = () => screen.getByTestId("titlebar-jira");
        const context = () => screen.getByTestId("titlebar-context");
        const inMenu = async (name: string) => {
          fireEvent.pointerDown(screen.getByTestId("titlebar-overflow-menu"), {
            button: 0,
            ctrlKey: false,
          });
          await userEvent.click(await screen.findByRole("menuitem", { name }));
        };
        const inPalette = async (name: string) => {
          fireEvent.keyDown(window, { key: "k", metaKey: true });
          const field = await screen.findByRole("textbox", {
            name: "Search commands",
          });
          await userEvent.type(field, `${name}{Enter}`);
        };

        it.each([
          ["the button", () => userEvent.click(button())],
          [
            "the menu of a narrow window",
            () => inMenu(ui().jira ? "Hide Jira" : "Show Jira"),
          ],
          ["the palette", () => inPalette("jira")],
          ["the shortcut", () => keys("{Meta>}j{/Meta}")],
        ])("all Jira entry points toggle the same view: %s", async (_, toggle) => {
          await showShell(1400);
          await openFile();
          await waitFor(() => expect(code()).toHaveFocus());
          // The first time it has to be loaded, then it is there at once.
          for (const _again of [1, 2]) {
            expect(button()).toHaveAttribute("aria-pressed", "false");
            expect(button()).toHaveAccessibleName("Show Jira (⌘J)");
            expect(context()).toHaveTextContent("aOne");

            await toggle();
            await waitFor(() => expect(issue("ABC-1")).not.toBeNull());
            await settle();
            expect(terminalCover()).toBe("jira");
            expect(button()).toHaveAttribute("aria-pressed", "true");
            expect(button()).toHaveAccessibleName("Hide Jira (⌘J)");
            // It has the issues of all projects.
            expect(context()).toHaveTextContent(/^Jira$/);
            expect(jira()).toContainElement(
              document.activeElement as HTMLElement,
            );

            await toggle();
            await settle();
            expect(ui().jira).toBeNull();
            expect(code()).toHaveFocus();
          }
        });

        it("are there in place of the one for the tasks, which keeps its command", async () => {
          await showShell(1400);
          expect(screen.queryByTestId("titlebar-tasks-panel")).toBeNull();
          fireEvent.pointerDown(screen.getByTestId("titlebar-overflow-menu"), {
            button: 0,
            ctrlKey: false,
          });
          const entries = await screen.findAllByRole("menuitem");
          const names = entries.map(({ textContent }) => textContent);
          expect(names).toContain("Show Jira");
          expect(names.filter((name) => /tasks/i.test(name!))).toEqual([]);
          await keys("{Escape}");

          await inPalette("tasks");
          expect(ui().sidePanel).toBe("tasks");
          expect(
            await screen.findByRole("complementary", { name: "Tasks" }),
          ).toBeVisible();
        });

        it("the button gives the keyboard back also where a click takes it", async () => {
          await showShell(1400);
          await openFile();
          focusTerminal();
          await userEvent.click(button());
          await waitFor(() => expect(issue("ABC-1")).not.toBeNull());
          await userEvent.click(button());
          expect(terminals()).toHaveFocus();
          expect(button()).not.toHaveFocus();
        });

        it("the button does its work once for a key that is held down", async () => {
          await showShell(1400);
          button().focus();
          await keys("{Enter>}");
          await waitFor(() => expect(issue("ABC-1")).not.toBeNull());
          const held = { key: "Enter", code: "Enter", repeat: true };
          expect(fireEvent.keyDown(document.activeElement!, held)).toBe(false);
          await keys("{/Enter}");
          expect(ui().jira).not.toBeNull();
          expect(useJiraStore.getState().selected).toBeNull();
        });

        it("the buttons of what is behind Jira say what they do", async () => {
          await showShell(1400);
          await openFile();
          const others = () =>
            ["titlebar-editor", "titlebar-git-panel"].map((id) => {
              const other = screen.getByTestId(id);
              return [
                other.getAttribute("aria-label"),
                other.getAttribute("aria-pressed"),
              ];
            });
          const shown = [
            ["Hide editor (⌘E)", "true"],
            ["Hide git panel", "true"],
          ];
          const behind = [
            ["Show editor (⌘E)", "false"],
            ["Show git panel", "false"],
          ];
          expect(others()).toEqual(shown);
          await openJira();
          expect(others()).toEqual(behind);
          // A press goes on to bring them in sight.
          act(() => ui().setPreviewed("t2"));
          expect(others()).toEqual(behind);
          expect(context()).toHaveTextContent("aTwo");
          act(() => ui().setPreviewed(null));
          await inMenu("Show git panel");
          expect(ui()).toMatchObject({ jira: null, sidePanel: "git" });
          expect(others()).toEqual(shown);
        });

        it.each(["w", "j"])(
          "Command and %s close Jira from its search field, and nothing else",
          async (key) => {
            await showShell(1400);
            focusTerminal();
            await openJira();
            await userEvent.type(search(), "abc");
            const press = { key, code: `Key${key.toUpperCase()}`, metaKey: true };
            // Kept from the system, whose menu would ask to quit.
            expect(fireEvent.keyDown(search(), press)).toBe(false);
            expect(ui().jira).toBeNull();
            expect(terminals()).toHaveFocus();
            expect(
              fireEvent.keyDown(terminals(), { ...press, repeat: true }),
            ).toBe(false);
            expect(ui().jira).toBeNull();
            expect(closing()).toBeNull();
          },
        );
      });

      describe("no terminal ends or gets a command by it", () => {
        const pty = () => ({ closePty: vi.fn(async () => undefined) });

        it("the shortcut that closes a pane closes Jira first", async () => {
          await showShell(1400);
          focusTerminal();
          await openJira();
          await keys("{Meta>}w{/Meta}");
          expect(ui().jira).toBeNull();
          expect(closing()).toBeNull();
          expect(terminals()).toHaveFocus();
          await keys("{Meta>}w{/Meta}");
          expect(closing()).toMatchObject({ kind: "terminal", sessionId: "t1" });
        });

        it("Jira stays when a workspace is closed or stopped in the list", async () => {
          await showShell(1400);
          useTerminalStore.getState().ensureSession("t1", "p1");
          await openJira();
          const view = jira();
          const ptyApi = pty() as Partial<PtyApi> as PtyApi;

          act(() => requestCloseWorkspace("w1", { stops: true }));
          expect(closing()).toMatchObject({ workspaceId: "w1", stops: true });
          act(() => useCloseRequestStore.getState().clear());
          await act(() => stopWorkspace("w1", ["t1"], { ptyApi }));
          expect(jira()).toBe(view);
          expect(terminalCover()).toBe("jira");

          await act(() =>
            executeClose(
              {
                kind: "workspace",
                workspaceId: "w1",
                projectId: "p1",
                name: "One",
                terminalIds: ["t1"],
              },
              { ptyApi },
            ),
          );
          expect(useWorkspaceStore.getState().activeWorkspaceId).toBe("w2");
          expect(jira()).toBe(view);
          expect(terminalCover()).toBe("jira");
          const pane = await screen.findByTestId("terminal-t2");
          expect(isCovered(pane)).toBe(true);
          // The terminal in its place has not taken the keyboard.
          expect(jira()).toContainElement(
            document.activeElement as HTMLElement,
          );
          act(() => ui().closeJira());
          expect(pane).toHaveFocus();
        });
      });

      describe("and the keyboard", () => {
        const palette = () =>
          screen.findByRole("textbox", { name: "Search commands" });

        it("goes to Jira, and with Escape back to the terminal", async () => {
          await showShell(1400);
          focusTerminal();
          const seen = vi.fn();
          terminals().addEventListener("keydown", seen);
          act(() => ui().openJira());
          // At once, also while the view is loaded.
          expect(terminals()).not.toHaveFocus();
          await waitFor(() => expect(issue("ABC-1")).not.toBeNull());
          expect(jira()).toContainElement(
            document.activeElement as HTMLElement,
          );
          await keys("{Escape>}");
          expect(ui().jira).toBeNull();
          expect(terminals()).toHaveFocus();
          // Held down, it would stop what the agent does.
          fireEvent.keyDown(terminals(), { key: "Escape", repeat: true });
          expect(seen).not.toHaveBeenCalled();
          await keys("{/Escape}");
        });

        it("does not get a key that is still held down from what closed Jira", async () => {
          await showShell(1400);
          focusTerminal();
          await openJira();
          screen.getByTestId("titlebar-git-panel").focus();
          await keys("{Enter>}");
          expect(ui().jira).toBeNull();
          expect(terminals()).toHaveFocus();
          // It would answer what the agent asks.
          const press = (init: KeyboardEventInit) =>
            fireEvent.keyDown(terminals(), {
              key: "Enter",
              code: "Enter",
              ...init,
            });
          expect(press({ repeat: true })).toBe(false);
          await keys("{/Enter}");
          expect(press({})).toBe(true);
          expect(press({ repeat: true })).toBe(true);
        });

        it("goes back to the code, or to a field of the panel", async () => {
          await showShell(1400);
          await openFile();
          await waitFor(() => expect(code()).toHaveFocus());
          await openJira();
          act(() => ui().closeJira());
          expect(code()).toHaveFocus();

          await userEvent.click(
            screen.getByRole("button", { name: "Create branch" }),
          );
          const field = screen.getByRole("textbox", { name: "New branch name" });
          act(() => field.focus());
          await openJira();
          act(() => ui().toggleJira());
          expect(field).toHaveFocus();
        });

        it("goes to the terminal when it was in the title bar or the list", async () => {
          await showShell(1400);
          act(() => screen.getByTestId("titlebar-toggle-sidebar").focus());
          await openJira();
          act(() => ui().closeJira());
          expect(terminals()).toHaveFocus();
        });

        it("goes to the code when that covers the terminal by now", async () => {
          await showShell(1400);
          await openFile();
          focusTerminal();
          await openJira();
          resizeTo(464);
          act(() => ui().closeJira());
          expect(terminalCover()).toBe("editor");
          await waitFor(() => expect(code()).toHaveFocus());
        });

        it("comes back to Jira after a dialog, also to its field", async () => {
          await showShell(1400);
          focusTerminal();
          await openJira();
          await userEvent.click(issue("ABC-2")!);
          fireEvent.keyDown(window, { key: "k", metaKey: true });
          await palette();
          await keys("{Escape}");
          await waitFor(() => expect(issue("ABC-2")).toHaveFocus());
          expect(terminalCover()).toBe("jira");

          await userEvent.click(search());
          // As WebKit does it: a click takes them, and the button gets none.
          act(() => search().blur());
          fireEvent.click(screen.getByRole("button", { name: /settings/i }));
          await screen.findByRole("dialog");
          await keys("{Escape}");
          await waitFor(() => expect(search()).toHaveFocus());
        });

        it("goes to Jira when the palette opened it, and back when that closes it", async () => {
          await showShell(1400);
          await openFile();
          await waitFor(() => expect(code()).toHaveFocus());
          // The first time it has to be loaded, then it is there at once.
          for (const _again of [1, 2]) {
            fireEvent.keyDown(window, { key: "k", metaKey: true });
            await palette();
            act(() => ui().openJira());
            await keys("{Escape}");
            await settle();
            await waitFor(() => expect(issue("ABC-1")).not.toBeNull());
            expect(jira()).toContainElement(
              document.activeElement as HTMLElement,
            );

            fireEvent.keyDown(window, { key: "k", metaKey: true });
            await palette();
            act(() => ui().closeJira());
            await keys("{Escape}");
            await waitFor(() => expect(code()).toHaveFocus());
          }
        });
      });
    });
  });

  it("Jira works without a project", async () => {
    const api = createMockApi();
    resetStores(api);
    resetJiraStoreForTests();
    setJiraApi(fakeJiraApi());
    useProjectStore.getState().hydrate([]);
    render(
      <AppShell
        dialogApi={{ openDirectory: async () => "/demo" }}
        workspaceApi={api}
      />,
    );
    const start = () => screen.queryByRole("heading", { level: 1 });
    expect(start()).toBeVisible();
    const main = document.querySelectorAll("#workspace-main");
    expect(main).toHaveLength(1);

    await userEvent.click(screen.getByTestId("titlebar-jira"));
    expect(await screen.findByText("Title of ABC-1")).toBeVisible();
    expect(screen.getByTestId("titlebar-context")).toHaveTextContent("Jira");
    expect(terminalCover()).toBe("jira");
    expect(start()).toBeNull();
    expect(document.querySelector("#workspace-main")).toBe(main[0]);
    expect(shownTerminal()).toBeNull();

    await userEvent.click(screen.getByTestId("titlebar-jira"));
    expect(start()).toBeVisible();

    act(() => useUiStore.getState().openJira());
    await userEvent.click(
      screen.getAllByRole("button", { name: /open project/i })[0]!,
    );
    await waitFor(() => expect(useUiStore.getState().jira).toBeNull());
    expect(useProjectStore.getState().activeProjectId).toBe("p-1");

    // Again the same one: the user wants to see it.
    act(() => useUiStore.getState().openJira());
    await userEvent.click(screen.getByRole("button", { name: /open project/i }));
    await waitFor(() => expect(useUiStore.getState().jira).toBeNull());
    resetJiraStoreForTests();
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
