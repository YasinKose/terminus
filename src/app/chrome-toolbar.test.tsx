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
import { AppShell } from "@/app/AppShell";
import {
  resetEditorForTests,
  useEditorStore,
} from "@/features/editor/editorStore";
import { createTerminalLeaf } from "@/features/panes/model";
import { parseRoot } from "@/features/panes/parseRoot";
import { collectTerminals } from "@/features/panes/tree";
import {
  setProjectStoreWorkspaceBridge,
  useProjectStore,
} from "@/features/projects/projectStore";
import { useProfileStore } from "@/features/profiles/profileStore";
import { useSessionMemory } from "@/features/sessions/sessionMemory";
import { useSettingsStore } from "@/features/settings/settingsStore";
import {
  getDefaultTerminalRuntimeRegistry,
  resetDefaultTerminalRuntimeRegistryForTests,
} from "@/features/terminal/runtime";
import { useUiStore } from "@/features/ui/uiStore";
import { useWorkspaceStore } from "@/features/workspaces/workspaceStore";
import type {
  ProjectRecord,
  WorkspaceRecord,
} from "@/lib/tauri/contracts";
import type { WorkspaceApi } from "@/lib/tauri/workspaces";
import { useRecoveryStore } from "@/features/settings/recoveryStore";
import type { EditorApi } from "@/lib/tauri/editor";
import type { RecoveryApi } from "@/lib/tauri/recovery";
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
  overrides?: Partial<WorkspaceRecord>,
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
    ...overrides,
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
      if (existing) return existing;
      const n = projects.length + 1;
      const p = project(`p-${n}`, input.path);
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
  useUiStore.setState({ sidebarCollapsed: false });
  useSettingsStore.setState({ settingsOpen: false, zenMode: false });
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

function renderShell(api: WorkspaceApi) {
  return render(
    <AppShell
      dialogApi={{ openDirectory: async () => null }}
      workspaceApi={api}
    />,
  );
}

describe("chrome toolbar discoverability", () => {
  afterEach(() => {
    cleanup();
  });

  beforeEach(() => {
    vi.stubGlobal("crypto", {
      randomUUID: () => "term-leaf-new",
    });
  });

  it("exposes titlebar settings and command palette buttons", async () => {
    const p1 = project("p1", "/a", "w1");
    const w1 = workspace("w1", "p1", "Main", 0);
    const api = createMockApi({ projects: [p1], workspaces: [w1] });
    resetStores(api);
    await useProjectStore.getState().bootstrap();
    await useProjectStore.getState().selectProject("p1");

    const user = userEvent.setup();
    const { container } = renderShell(api);

    expect(
      within(container).getByTestId("titlebar-settings"),
    ).toBeInTheDocument();
    expect(
      within(container).getByTestId("titlebar-command-palette"),
    ).toBeInTheDocument();

    await user.click(within(container).getByTestId("titlebar-settings"));
    expect(useSettingsStore.getState().settingsOpen).toBe(true);
  });

  it("shows the active project and workspace with terminal actions in the titlebar", async () => {
    const p1 = project("p1", "/a", "w1");
    const w1 = workspace("w1", "p1", "Main", 0);
    const api = createMockApi({ projects: [p1], workspaces: [w1] });
    resetStores(api);
    await useProjectStore.getState().bootstrap();
    await useProjectStore.getState().selectProject("p1");

    const { container } = renderShell(api);

    const titlebar = within(container).getByRole("banner");
    expect(within(titlebar).getByTestId("titlebar-context")).toHaveTextContent(
      "aMain",
    );

    const toolbar = within(titlebar).getByTestId("workspace-action-toolbar");
    expect(
      within(toolbar).getByTestId("workspace-action-new-terminal"),
    ).toBeEnabled();
    expect(
      within(toolbar).getByTestId("workspace-action-split-h"),
    ).toBeEnabled();
    expect(
      within(toolbar).getByTestId("workspace-action-split-v"),
    ).toBeEnabled();
  });

  it("creates a split when new terminal toolbar action is clicked", async () => {
    const leaf = {
      type: "terminal" as const,
      id: "t1",
      profileId: null,
      titleOverride: null,
      initialCwd: "",
    };
    const p1 = project("p1", "/a", "w1");
    const w1 = workspace("w1", "p1", "Main", 0, {
      rootJson: JSON.stringify(leaf),
      activePaneId: "t1",
    });
    const api = createMockApi({ projects: [p1], workspaces: [w1] });
    resetStores(api);
    await useProjectStore.getState().bootstrap();
    await useProjectStore.getState().selectProject("p1");

    const user = userEvent.setup();
    const { container } = renderShell(api);

    await user.click(
      within(container).getByTestId("workspace-action-new-terminal"),
    );

    await waitFor(() => {
      const ws = useWorkspaceStore.getState().getWorkspace("w1");
      expect(ws?.rootJson).toBeTruthy();
      const root = JSON.parse(ws!.rootJson!) as { type: string };
      expect(root.type).toBe("split");
    });
  });

  describe("with several profiles", () => {
    const profile = (
      id: string,
      name: string,
      isDefault: boolean,
      cwdOverride: string | null = null,
    ) => ({
      id,
      name,
      executable: null,
      argsJson: "[]",
      envJson: "{}",
      cwdOverride,
      isDefault,
    });
    const newLeaf = () => {
      const root = parseRoot(
        useWorkspaceStore.getState().getWorkspace("w1")?.rootJson,
      );
      return collectTerminals(root).find(({ id }) => id === "term-leaf-new");
    };

    async function openShell() {
      const api = createMockApi({
        projects: [project("p1", "/a", "w1")],
        workspaces: [
          workspace("w1", "p1", "Main", 0, {
            rootJson: JSON.stringify(createTerminalLeaf("t1")),
            activePaneId: "t1",
          }),
        ],
      });
      resetStores(api);
      await useProjectStore.getState().bootstrap();
      await useProjectStore.getState().selectProject("p1");
      const { container } = renderShell(api);
      act(() =>
        useProfileStore.getState().hydrate([
          profile("bash", "Git Bash", false),
          profile("wsl", "Ubuntu", true),
        ]),
      );
      return within(container);
    }

    beforeEach(() => {
      vi.stubGlobal(
        "ResizeObserver",
        class {
          observe() {}
          unobserve() {}
          disconnect() {}
        },
      );
    });

    afterEach(() => {
      cleanup();
      useProfileStore.getState().hydrate([]);
      useSessionMemory.setState({ entries: {} });
      vi.unstubAllGlobals();
    });

    it("opens the chosen one from the arrow and leaves the keyboard to it", async () => {
      const user = userEvent.setup();
      const shell = await openShell();
      const arrow = shell.getByRole("button", {
        name: "New terminal with another profile",
      });
      await user.click(arrow);
      expect(
        screen.getAllByRole("menuitem").map((item) => item.textContent),
      ).toEqual(["Git Bash", "Ubuntu"]);
      expect(
        screen.getByRole("menuitem", { name: /^Ubuntu\s*Default profile$/ }),
      ).toBeVisible();
      await user.click(screen.getByRole("menuitem", { name: "Git Bash" }));

      await waitFor(() => expect(newLeaf()?.profileId).toBe("bash"));
      expect(arrow).not.toHaveFocus();
    });

    it.each([
      // Empty: the profile decides.
      { own: "/repos", expected: "" },
      { own: null, expected: "/a/src" },
    ])(
      "starts it in the folder of the profile ($own), else in that of the terminal beside it",
      async ({ own, expected }) => {
        const user = userEvent.setup();
        const shell = await openShell();
        act(() => {
          useProfileStore.getState().hydrate([
            profile("bash", "Git Bash", false, own),
            profile("wsl", "Ubuntu", true),
          ]);
          useSessionMemory.setState({ entries: { t1: { cwd: "/a/src" } } });
        });
        await user.click(
          shell.getByRole("button", {
            name: "New terminal with another profile",
          }),
        );
        await user.click(screen.getByRole("menuitem", { name: "Git Bash" }));
        await waitFor(() => expect(newLeaf()?.initialCwd).toBe(expected));
      },
    );

    it.each([
      ["arrow", "Enter"],
      ["arrow", " "],
      ["overflow menu", "Enter"],
      ["overflow menu", " "],
    ])(
      "keeps a key that is still held down from the new terminal, from the %s with '%s'",
      async (place, key) => {
        const user = userEvent.setup();
        const shell = await openShell();
        const trigger =
          place === "arrow"
            ? shell.getByRole("button", {
                name: "New terminal with another profile",
              })
            : shell.getByTestId("titlebar-overflow-menu");
        const held = {
          key,
          code: key === " " ? "Space" : key,
          repeat: true,
        };
        trigger.focus();
        await user.keyboard(`{${key}>}`);
        const first = (await screen.findAllByRole("menuitem"))[0]!;
        // It must not choose the first entry of the menu that it opened.
        expect(fireEvent.keyDown(first, held)).toBe(false);
        expect(first).toBeInTheDocument();
        await user.keyboard(`{/${key}}`);

        const bash = screen.getByRole("menuitem", { name: /Git Bash$/ });
        bash.focus();
        await user.keyboard(`{${key}>}`);
        await waitFor(() => expect(newLeaf()?.profileId).toBe("bash"));
        expect(fireEvent.keyDown(document.body, held)).toBe(false);
        await user.keyboard(`{/${key}}`);
        expect(trigger).not.toHaveFocus();
      },
    );

    it("still opens the default one with the button itself", async () => {
      const user = userEvent.setup();
      const shell = await openShell();
      await user.click(shell.getByTestId("workspace-action-new-terminal"));
      await waitFor(() => expect(newLeaf()).toBeDefined());
      expect(newLeaf()?.profileId).toBeNull();
    });

    it("offers them in the compact overflow menu", async () => {
      const user = userEvent.setup();
      const shell = await openShell();
      fireEvent.pointerDown(shell.getByTestId("titlebar-overflow-menu"), {
        button: 0,
        ctrlKey: false,
      });
      await user.click(
        await screen.findByRole("menuitem", { name: "New terminal: Git Bash" }),
      );
      await waitFor(() => expect(newLeaf()?.profileId).toBe("bash"));
    });

    it("has no arrow while there is only one", async () => {
      const shell = await openShell();
      act(() =>
        useProfileStore.getState().hydrate([profile("wsl", "Ubuntu", true)]),
      );
      expect(
        shell.queryByRole("button", {
          name: "New terminal with another profile",
        }),
      ).toBeNull();
    });
  });

  describe("the editor", () => {
    const focus = vi.fn();
    const store = () => useEditorStore.getState();

    async function openShell() {
      const api = createMockApi({
        projects: [project("p1", "/a", "w1")],
        workspaces: [
          workspace("w1", "p1", "Main", 0, {
            rootJson: JSON.stringify(createTerminalLeaf("t1")),
            activePaneId: "t1",
          }),
        ],
      });
      resetStores(api);
      store().setApi({
        read: async (_, path) => ({
          path,
          text: "text",
          version: "v1",
          stamp: "s1",
          lineEnding: "lf",
          hasBom: false,
          byteSize: 4,
          readOnly: null,
        }),
      } as Partial<EditorApi> as EditorApi);
      await useProjectStore.getState().bootstrap();
      await useProjectStore.getState().selectProject("p1");
      await store().openFile({ projectId: "p1", root: "/a" }, "a.ts");
      store().setOpen(false);
      getDefaultTerminalRuntimeRegistry(() => ({
        open: vi.fn(),
        write: vi.fn(),
        focus,
        fit: vi.fn(),
        dispose: vi.fn(),
      }))
        .acquire("t1")
        .attach(document.createElement("div"));
      return within(renderShell(api).container);
    }

    beforeEach(() => {
      resetEditorForTests();
      stubWorkspaceWidth(1400);
    });
    afterEach(() => {
      cleanup();
      resetEditorForTests();
      resetDefaultTerminalRuntimeRegistryForTests();
      vi.unstubAllGlobals();
      vi.restoreAllMocks();
    });

    it("opens and closes with its button, left of the one for Git", async () => {
      const shell = await openShell();
      const button = shell.getByRole("button", { name: /^Show editor \(/ });
      expect(button).toHaveAttribute("aria-pressed", "false");
      expect(button.nextElementSibling).toBe(
        shell.getByTestId("titlebar-git-panel"),
      );
      await userEvent.click(button);
      expect(button).toHaveAttribute("aria-pressed", "true");
      expect(button).toHaveAccessibleName(/^Hide editor \(/);
      const code = await shell.findByRole("textbox", { name: "Text of a.ts" });
      await waitFor(() => expect(code).toHaveFocus());

      focus.mockClear();
      await userEvent.click(button);
      expect(button).toHaveAttribute("aria-pressed", "false");
      expect(focus).toHaveBeenCalledOnce();
      expect(store().tabs).toHaveLength(1);
    });

    it("gets no line from the Enter that still is held down on its button", async () => {
      const shell = await openShell();
      shell.getByTestId("titlebar-editor").focus();
      await userEvent.keyboard("{Enter>}");
      const code = await shell.findByRole("textbox", { name: "Text of a.ts" });
      await waitFor(() => expect(code).toHaveFocus());
      const held = { key: "Enter", code: "Enter", repeat: true };
      expect(fireEvent.keyDown(code, held)).toBe(false);
      await userEvent.keyboard("{/Enter}");
      expect(code).toHaveTextContent(/^text$/);
      expect(store().tabs[0]?.isDirty).toBe(false);
    });

    it("opens and closes from the compact overflow menu", async () => {
      const shell = await openShell();
      const choose = async (name: string) => {
        fireEvent.pointerDown(shell.getByTestId("titlebar-overflow-menu"), {
          button: 0,
          ctrlKey: false,
        });
        await userEvent.click(await screen.findByRole("menuitem", { name }));
      };
      await choose("Show editor");
      const code = await shell.findByRole("textbox", { name: "Text of a.ts" });
      await waitFor(() => expect(code).toHaveFocus());
      focus.mockClear();
      await choose("Hide editor");
      expect(store().isOpen).toBe(false);
      await waitFor(() => expect(focus).toHaveBeenCalled());
      expect(shell.getByTestId("titlebar-overflow-menu")).not.toHaveFocus();
    });
  });

  it("offers titlebar actions from the compact overflow menu", async () => {
    const p1 = project("p1", "/a", "w1");
    const w1 = workspace("w1", "p1", "Main", 0);
    const api = createMockApi({ projects: [p1], workspaces: [w1] });
    resetStores(api);
    await useProjectStore.getState().bootstrap();
    await useProjectStore.getState().selectProject("p1");

    const { container } = renderShell(api);
    fireEvent.pointerDown(
      within(container).getByTestId("titlebar-overflow-menu"),
      { button: 0, ctrlKey: false },
    );

    expect(
      await screen.findByRole("menuitem", { name: "New terminal" }),
    ).toBeVisible();
    expect(
      screen.getByRole("menuitem", { name: "Show git panel" }),
    ).toBeVisible();
    expect(
      screen.getByRole("menuitem", { name: "Command palette" }),
    ).toBeVisible();
  });
});
