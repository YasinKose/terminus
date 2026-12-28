import { act, renderHook } from "@testing-library/react";
import { toast } from "sonner";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createTerminalLeaf } from "@/features/panes/model";
import {
  setProjectStoreWorkspaceBridge,
  useProjectStore,
} from "@/features/projects/projectStore";
import {
  getDefaultTerminalRuntimeRegistry,
  resetDefaultTerminalRuntimeRegistryForTests,
} from "@/features/terminal/runtime";
import { useTerminalStore } from "@/features/terminal/terminalStore";
import { useUiStore } from "@/features/ui/uiStore";
import { useWorkspaceStore } from "@/features/workspaces/workspaceStore";
import type {
  ProjectRecord,
  WorkspaceRecord,
} from "@/lib/tauri/contracts";
import type { WorkspaceApi } from "@/lib/tauri/workspaces";
import { buildCommands, filterCommands } from "./commandRegistry";
import { useCommandActions } from "./useCommandActions";

const ctx = {
  openSettings: vi.fn(),
  toggleSidebar: vi.fn(),
  toggleFocus: vi.fn(),
  toggleZen: vi.fn(),
  toggleGitPanel: vi.fn(),
  toggleSnippetsPanel: vi.fn(),
  toggleTasksPanel: vi.fn(),
  toggleTmuxPanel: vi.fn(),
  toggleEditor: vi.fn(),
  toggleJira: vi.fn(),
  openPalette: vi.fn(),
  newWorkspace: vi.fn(),
  newTerminal: vi.fn(),
  newTerminalChoices: [],
  splitHorizontal: vi.fn(),
  splitVertical: vi.fn(),
  closePane: vi.fn(),
  stopTerminal: vi.fn(),
  stopWorkspace: vi.fn(),
  continueTerminal: vi.fn(),
  hidePane: vi.fn(),
  toggleWaiting: vi.fn(),
  answerQuestions: vi.fn(),
  nextWaiting: vi.fn(),
  previousTerminal: vi.fn(),
  findInTerminal: vi.fn(),
  findInTerminals: vi.fn(),
  askForTerminal: vi.fn(),
  goToCommand: vi.fn(),
  focusNeighborPane: vi.fn(),
  nextWorkspace: vi.fn(),
  prevWorkspace: vi.fn(),
  selectProject: vi.fn(),
  selectWorkspace: vi.fn(),
  projects: [{ id: "p1", displayName: "Terminus" }],
  workspaces: [{ id: "w1", name: "Workspace 1", projectId: "p1" }],
  activeProjectId: "p1",
};

describe("commandRegistry", () => {
  it("includes core and navigation commands", () => {
    const cmds = buildCommands(ctx);
    expect(cmds.some((c) => c.id === "newTerminal")).toBe(true);
    expect(cmds.some((c) => c.id === "project:p1")).toBe(true);
    expect(cmds.some((c) => c.id === "workspace:w1")).toBe(true);
  });

  it("filters by label", () => {
    const cmds = buildCommands(ctx);
    const filtered = filterCommands(cmds, "sidebar");
    expect(filtered.map((c) => c.id).sort()).toEqual(
      ["toggleSidebar", "toggleZen"].sort(),
    );
  });

  it("opens a new terminal with a profile the user names", async () => {
    expect(
      filterCommands(buildCommands(ctx), "new terminal").map((c) => c.id),
    ).toEqual(["newTerminal"]);
    const cmds = buildCommands({
      ...ctx,
      newTerminalChoices: [
        { profileId: null, name: "System shell", isDefault: true },
        { profileId: "bash", name: "Git Bash", isDefault: false },
      ],
    });
    expect(
      filterCommands(cmds, "new terminal").map((c) => c.label),
    ).toEqual([
      "New terminal",
      "New terminal: System shell",
      "New terminal: Git Bash",
    ]);
    const [bash] = filterCommands(cmds, "git bash");
    await bash?.run();
    expect(ctx.newTerminal).toHaveBeenLastCalledWith("bash");
  });

  it("has the editor, which is found by what is in it", async () => {
    const [editor, ...others] = filterCommands(buildCommands(ctx), "code");
    expect(others).toEqual([]);
    expect(editor).toMatchObject({ id: "toggleEditor", label: "Toggle editor" });
    await editor?.run();
    expect(ctx.toggleEditor).toHaveBeenCalledOnce();
  });

  it("has Jira, and still the tasks, which have no button any more", async () => {
    const commands = buildCommands(ctx);
    expect(commands.some((c) => c.id === "toggleTasksPanel")).toBe(true);
    for (const query of ["jira", "issue"]) {
      const [jira, ...others] = filterCommands(commands, query);
      expect(others).toEqual([]);
      expect(jira).toMatchObject({ id: "toggleJira", label: "Toggle Jira" });
    }
    await commands.find((c) => c.id === "toggleJira")?.run();
    expect(ctx.toggleJira).toHaveBeenCalledOnce();
  });

  it("knows which commands are about a terminal that is in sight", () => {
    const ids = buildCommands(ctx)
      .filter((c) => c.needsTerminal)
      .map((c) => c.id);
    expect(ids.sort()).toEqual(
      [
        "toggleFocus",
        "findInTerminal",
        "prevCommand",
        "nextCommand",
        "focusPaneLeft",
        "focusPaneRight",
        "focusPaneUp",
        "focusPaneDown",
        "stopTerminal",
        "stopWorkspace",
        "continueTerminal",
        "hidePane",
      ].sort(),
    );
  });

  it("runs command functions", async () => {
    const cmds = buildCommands(ctx);
    const settings = cmds.find((c) => c.id === "openSettings");
    await settings?.run();
    expect(ctx.openSettings).toHaveBeenCalled();
  });
});

function project(): ProjectRecord {
  return {
    id: "p1",
    canonicalPath: "/tmp/p1",
    displayName: "Terminus",
    color: "#fff",
    lastActiveWorkspaceId: "w1",
    createdAt: 1,
    updatedAt: 1,
  };
}

function workspace(id: string, name: string, position: number): WorkspaceRecord {
  return {
    id,
    projectId: "p1",
    name,
    rootJson: null,
    activePaneId: null,
    position,
    createdAt: 1,
    updatedAt: 1,
  };
}

function createWorkspaceApi(
  projectRecord: ProjectRecord,
  workspaceRecords: WorkspaceRecord[],
): WorkspaceApi {
  return {
    loadBootstrapState: vi.fn(async () => ({
      projects: [projectRecord],
      workspaces: workspaceRecords,
      profiles: [],
      settings: {},
    })),
    addProject: vi.fn(),
    removeProject: vi.fn(),
    renameProject: vi.fn(),
    ensureDefaultWorkspace: vi.fn(),
    setLastActiveWorkspace: vi.fn(async (_projectId, workspaceId) => ({
      ...projectRecord,
      lastActiveWorkspaceId: workspaceId,
    })),
    saveWorkspace: vi.fn(async (record) => record),
    saveTwoWorkspaces: vi.fn(),
    deleteWorkspace: vi.fn(),
  };
}

describe("useCommandActions workspace persistence", () => {
  beforeEach(() => {
    vi.stubGlobal("crypto", {
      randomUUID: () => "w-new",
    });
  });

  function setup() {
    const p1 = project();
    const w1 = workspace("w1", "One", 0);
    const w2 = workspace("w2", "Two", 1);
    const api = createWorkspaceApi(p1, [w1, w2]);
    useProjectStore.setState({
      projects: [p1],
      activeProjectId: "p1",
      bootstrapped: true,
    });
    useWorkspaceStore.setState({
      workspaces: [],
      activeWorkspaceId: null,
    });
    useProjectStore.getState().setApi(api);
    useWorkspaceStore.getState().setApi(api);
    useWorkspaceStore.getState().hydrateFromBootstrap([w1, w2]);
    setProjectStoreWorkspaceBridge(useWorkspaceStore.getState());
    return { api };
  }

  it("persists a workspace created through the command action", async () => {
    const { api } = setup();
    await useWorkspaceStore.getState().activateWorkspace("w1");
    const persistSelection = vi.spyOn(api, "setLastActiveWorkspace");
    const { result } = renderHook(() =>
      useCommandActions({
        setPaletteOpen: vi.fn(),
        openTerminalsSearch: vi.fn(),
      }),
    );

    await act(async () => {
      await result.current.newWorkspace();
    });

    expect(persistSelection).toHaveBeenCalledWith("p1", "w-new");
  });

  it("persists next and previous workspace commands", async () => {
    const { api } = setup();
    await useWorkspaceStore.getState().activateWorkspace("w1");
    const persistSelection = vi.spyOn(api, "setLastActiveWorkspace");
    const { result } = renderHook(() =>
      useCommandActions({
        setPaletteOpen: vi.fn(),
        openTerminalsSearch: vi.fn(),
      }),
    );

    await act(async () => {
      await result.current.nextWorkspace();
    });
    expect(persistSelection).toHaveBeenCalledWith("p1", "w2");

    await act(async () => {
      await result.current.prevWorkspace();
    });
    expect(persistSelection).toHaveBeenCalledWith("p1", "w1");
  });

  it("says how to go back in a program that uses the whole screen", async () => {
    setup();
    const hint = vi.spyOn(toast, "info");
    useWorkspaceStore.setState((state) => ({
      activeWorkspaceId: "w1",
      workspaces: state.workspaces.map((item) => ({
        ...item,
        rootJson: JSON.stringify(createTerminalLeaf("t-a")),
        activePaneId: "t-a",
      })),
    }));
    let wholeScreen = false;
    const goToCommand = vi.fn(() => !wholeScreen);
    getDefaultTerminalRuntimeRegistry(() => ({
      open: vi.fn(),
      write: vi.fn(),
      focus: vi.fn(),
      fit: vi.fn(),
      dispose: vi.fn(),
      goToCommand,
    })).acquire("t-a");
    const { result } = renderHook(() =>
      useCommandActions({
        setPaletteOpen: vi.fn(),
        openTerminalsSearch: vi.fn(),
      }),
    );

    result.current.goToCommand("previous");
    expect(goToCommand).toHaveBeenCalledWith("previous");
    expect(hint).not.toHaveBeenCalled();
    wholeScreen = true;
    result.current.goToCommand("next");
    expect(hint).toHaveBeenCalledOnce();
    resetDefaultTerminalRuntimeRegistryForTests();
  });

  it("clears per-pane focus when splitting via command actions", async () => {
    const p1 = project();
    const root = {
      type: "split" as const,
      id: "s-1",
      direction: "row" as const,
      children: [createTerminalLeaf("t-a"), createTerminalLeaf("t-b")],
      sizes: [50, 50],
    };
    const w1 = workspace("w1", "One", 0);
    w1.rootJson = JSON.stringify(root);
    w1.activePaneId = "t-a";
    const api = createWorkspaceApi(p1, [w1]);
    useProjectStore.setState({
      projects: [p1],
      activeProjectId: "p1",
      bootstrapped: true,
    });
    useWorkspaceStore.setState({
      workspaces: [],
      activeWorkspaceId: null,
    });
    useProjectStore.getState().setApi(api);
    useWorkspaceStore.getState().setApi(api);
    useWorkspaceStore.getState().hydrateFromBootstrap([w1]);
    setProjectStoreWorkspaceBridge(useWorkspaceStore.getState());
    await useWorkspaceStore.getState().activateWorkspace("w1");
    useUiStore.setState({ focusedPanes: { w1: "t-a" } });

    let leafSeq = 0;
    vi.stubGlobal("crypto", {
      randomUUID: () => {
        leafSeq += 1;
        return `id-${leafSeq}`;
      },
    });

    const { result } = renderHook(() =>
      useCommandActions({
        setPaletteOpen: vi.fn(),
        openTerminalsSearch: vi.fn(),
      }),
    );

    await act(async () => {
      await result.current.splitHorizontal();
    });

    expect(useUiStore.getState().focusedPanes["w1"]).toBeNull();
  });

  it("opens the new pane in the active pane's folder and searches in it", async () => {
    const p1 = project();
    const w1 = workspace("w1", "One", 0);
    w1.rootJson = JSON.stringify(createTerminalLeaf("t-a"));
    w1.activePaneId = "t-a";
    const api = createWorkspaceApi(p1, [w1]);
    useProjectStore.setState({
      projects: [p1],
      activeProjectId: "p1",
      bootstrapped: true,
    });
    useProjectStore.getState().setApi(api);
    useWorkspaceStore.getState().setApi(api);
    useWorkspaceStore.getState().hydrateFromBootstrap([w1]);
    await useWorkspaceStore.getState().activateWorkspace("w1");
    useTerminalStore.getState().ensureSession("t-a", "p1");
    useTerminalStore.getState().setCwd("t-a", "/work/sub");

    const { result } = renderHook(() =>
      useCommandActions({
        setPaletteOpen: vi.fn(),
        openTerminalsSearch: vi.fn(),
      }),
    );
    act(() => result.current.findInTerminal());
    expect(useUiStore.getState().terminalSearch?.sessionId).toBe("t-a");

    await act(async () => {
      await result.current.splitHorizontal();
    });
    const saved = useWorkspaceStore.getState().getWorkspace("w1");
    const root = JSON.parse(saved?.rootJson ?? "null");
    expect(root.children[1].initialCwd).toBe("/work/sub");

    const right = saved?.activePaneId;
    expect(right).toBe(root.children[1].id);
    await act(async () => {
      await result.current.focusNeighborPane("left");
    });
    expect(useWorkspaceStore.getState().getWorkspace("w1")?.activePaneId).toBe(
      "t-a",
    );
    await act(async () => {
      await result.current.focusNeighborPane("left");
    });
    expect(useWorkspaceStore.getState().getWorkspace("w1")?.activePaneId).toBe(
      "t-a",
    );
  });
});
