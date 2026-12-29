import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { OverlayMark } from "@/components/ui/overlay-mark";
import { TooltipProvider } from "@/components/ui/tooltip";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  resetAttentionForTests,
  useAttentionStore,
} from "@/features/notifications/attention";
import {
  createTerminalLeaf,
  type PaneNode,
  type SplitContainer,
} from "@/features/panes/model";
import {
  resetEditorForTests,
  useEditorStore,
} from "@/features/editor/editorStore";
import { previousTerminal } from "@/features/notifications/openTerminal";
import { parseRoot } from "@/features/panes/parseRoot";
import { collectTerminalIds, collectVisibleIds } from "@/features/panes/tree";
import { useProfileStore } from "@/features/profiles/profileStore";
import { useProjectStore } from "@/features/projects/projectStore";
import { useSettingsStore } from "@/features/settings/settingsStore";
import {
  resetTerminalStoreForTests,
  useTerminalStore,
} from "@/features/terminal/terminalStore";
import { useUiStore } from "@/features/ui/uiStore";
import { WorkspaceArea } from "@/features/workspaces/WorkspaceArea";
import { useWorkspaceStore } from "@/features/workspaces/workspaceStore";
import type { WorkspaceRecord } from "@/lib/tauri/contracts";
import type { WorkspaceApi } from "@/lib/tauri/workspaces";
import {
  addTerminal,
  dropSession,
  enlargeSession,
  goBack,
  hideSession,
  moveSession,
  nextWaitingSession,
  renameSession,
  showSession,
} from "./sessionActions";

vi.mock("@/features/terminal/TerminalPane", () => ({
  TerminalPane: ({ sessionId }: { sessionId: string }) => (
    <div data-testid={`terminal-${sessionId}`} />
  ),
}));
vi.mock("@/features/terminal/splitCwd", () => ({
  resolveSplitCwd: async (id: string) =>
    useTerminalStore.getState().sessions[id]?.cwd ?? "",
}));

const row = (...ids: string[]): SplitContainer => ({
  type: "split",
  id: `split-${ids.join("")}`,
  direction: "row",
  children: ids.map((id) => createTerminalLeaf(id)),
  sizes: ids.map(() => 100 / ids.length),
});
const record = (
  id: string,
  projectId: string,
  root: PaneNode | null,
  activePaneId: string | null,
): WorkspaceRecord => ({
  id,
  projectId,
  name: id,
  rootJson: root && JSON.stringify(root),
  activePaneId,
  position: 0,
  createdAt: 0,
  updatedAt: 0,
});
const workspace = (id: string) =>
  useWorkspaceStore.getState().getWorkspace(id)!;
const root = (id: string) => parseRoot(workspace(id).rootJson);
const saveTwoWorkspaces = vi.fn<WorkspaceApi["saveTwoWorkspaces"]>(
  async (a, b) => [a, b],
);
// Slower than a click, so overlapping changes would start from the same layout.
const saveWorkspace = vi.fn<WorkspaceApi["saveWorkspace"]>(async (saved) => {
  await new Promise((resolve) => setTimeout(resolve, 5));
  return saved;
});

beforeEach(() => {
  saveTwoWorkspaces.mockClear();
  saveWorkspace.mockClear();
  resetTerminalStoreForTests();
  resetAttentionForTests();
  resetEditorForTests();
  useSettingsStore.setState({ settingsOpen: false });
  useUiStore.setState({ focusedPanes: {}, keptEmpty: {} });
  const project = { color: "#fff", createdAt: 0, updatedAt: 0 };
  const projects = [
    { ...project, id: "shop", displayName: "Shop", canonicalPath: "/shop", lastActiveWorkspaceId: "w1" },
    { ...project, id: "blog", displayName: "Blog", canonicalPath: "/blog", lastActiveWorkspaceId: "w3" },
  ];
  const api = {
    saveWorkspace,
    saveTwoWorkspaces,
    setLastActiveWorkspace: async (id: string) =>
      projects.find((item) => item.id === id),
  } as Partial<WorkspaceApi> as WorkspaceApi;
  useProjectStore.getState().setApi(api);
  useWorkspaceStore.getState().setApi(api);
  useProjectStore.setState({ activeProjectId: "shop", projects });
  useWorkspaceStore.setState({
    activeWorkspaceId: "w1",
    workspaces: [
      { ...record("w1", "shop", row("a", "b"), "a"), initialized: true },
      { ...record("w2", "shop", createTerminalLeaf("c"), "c"), initialized: false },
      { ...record("w3", "blog", null, null), initialized: false },
    ],
  });
});
afterEach(cleanup);

const showArea = () => {
  const Area = () => (
    <WorkspaceArea
      projectId="shop"
      workspaces={useWorkspaceStore((s) => s.workspaces).filter(
        ({ projectId }) => projectId === "shop",
      )}
      activeWorkspaceId="w1"
    />
  );
  return render(<Area />, { wrapper: TooltipProvider });
};

it("has no selected terminal in a workspace that is not on screen", () => {
  useWorkspaceStore.setState((state) => ({
    workspaces: state.workspaces.map((item) => ({ ...item, initialized: true })),
  }));
  showArea();
  const selected = (id: string) =>
    screen.getByTestId(`pane-leaf-${id}`).dataset.activePane;
  expect(selected("a")).toBe("true");
  expect(selected("c")).toBe("false");
});

describe("hiding and showing", () => {
  it("selects the first terminal still on screen", async () => {
    useUiStore.setState({ focusedPanes: { w1: "a" } });
    await hideSession("a");
    expect(collectVisibleIds(root("w1"))).toEqual(["b"]);
    expect(workspace("w1").activePaneId).toBe("b");
    expect(useUiStore.getState().focusedPanes.w1).toBeNull();
  });

  it("does not lose one of two changes made at once", async () => {
    await Promise.all([hideSession("a"), hideSession("b")]);
    expect(collectTerminalIds(root("w1"))).toEqual(["a", "b"]);
    expect(collectVisibleIds(root("w1"))).toEqual([]);
    expect(workspace("w1").activePaneId).toBeNull();
  });

  it("explains an empty screen and starts nothing", async () => {
    showArea();
    expect(screen.getByTestId("terminal-a")).toBeInTheDocument();
    await hideSession("a");
    await hideSession("b");
    expect(await screen.findByText("No terminal on screen")).toBeVisible();
    expect(screen.queryByTestId("terminal-a")).toBeNull();
    expect(collectTerminalIds(root("w1"))).toEqual(["a", "b"]);
  });

  it("shows a hidden terminal in its workspace and leaves a maximised one", async () => {
    await hideSession("b");
    useUiStore.setState({ focusedPanes: { w1: "a" } });
    useWorkspaceStore.setState({ activeWorkspaceId: "w2" });
    await showSession("b");
    expect(useWorkspaceStore.getState().activeWorkspaceId).toBe("w1");
    expect(collectVisibleIds(root("w1"))).toEqual(["a", "b"]);
    expect(workspace("w1").activePaneId).toBe("b");
    expect(useUiStore.getState().focusedPanes.w1).toBeNull();
  });
});

it.each([
  ["hides an editor over the terminals", { covers: true, isOpen: false }],
  ["leaves an editor beside the terminals", { covers: false, isOpen: true }],
])("a new terminal %s", async (_, { covers, isOpen }) => {
  useEditorStore.setState({ isOpen: true, covers });
  const id = await addTerminal("w1");
  expect(collectTerminalIds(root("w1"))).toContain(id);
  expect(useEditorStore.getState().isOpen).toBe(isOpen);
});

it("enlarges no terminal that the user has left meanwhile", async () => {
  const opened: (() => void)[] = [];
  const { projects } = useProjectStore.getState();
  useProjectStore.getState().setApi({
    saveWorkspace,
    saveTwoWorkspaces,
    setLastActiveWorkspace: async (id: string) => {
      await new Promise<void>((resolve) => opened.push(resolve));
      return projects.find((item) => item.id === id);
    },
  } as Partial<WorkspaceApi> as WorkspaceApi);
  const enlarging = enlargeSession("a");
  await waitFor(() => expect(opened).toHaveLength(1));
  const showing = showSession("b");
  opened[0]!();
  await enlarging;
  await waitFor(() => expect(opened).toHaveLength(2));
  opened[1]!();
  await showing;
  expect(workspace("w1").activePaneId).toBe("b");
  expect(useUiStore.getState().focusedPanes.w1).toBeFalsy();
});

describe("moving", () => {
  it("keeps the folder when the project changes, in one save", async () => {
    useTerminalStore.getState().ensureSession("a", "shop");
    useTerminalStore.getState().setCwd("a", "/shop/api");
    await hideSession("a");
    await moveSession("a", "w3");
    expect(saveTwoWorkspaces).toHaveBeenCalledTimes(1);
    expect(root("w3")).toMatchObject({
      id: "a",
      hidden: true,
      initialCwd: "/shop/api",
    });
    expect(workspace("w3").activePaneId).toBeNull();
    expect(useWorkspaceStore.getState().activeWorkspaceId).toBe("w1");
  });

  it("uses the old project's folder when the terminal never ran", async () => {
    await moveSession("a", "w3");
    expect(root("w3")).toMatchObject({ initialCwd: "/shop" });
    expect(workspace("w3").activePaneId).toBe("a");
  });

  it("leaves an emptied workspace empty", async () => {
    showArea();
    await moveSession("a", "w2");
    await moveSession("b", "w2");
    expect(
      await screen.findByRole("button", { name: "New terminal" }),
    ).toBeVisible();
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(root("w1")).toBeNull();
    expect(collectTerminalIds(root("w2"))).toEqual(["c", "a", "b"]);
    expect(workspace("w2").activePaneId).toBe("c");
  });

  it("starts an empty workspace with a profile the user chooses", async () => {
    const profile = {
      executable: null,
      argsJson: "[]",
      envJson: "{}",
      cwdOverride: null,
    };
    useProfileStore.getState().hydrate([
      { ...profile, id: "bash", name: "Git Bash", isDefault: false },
      { ...profile, id: "wsl", name: "Ubuntu", isDefault: true },
    ]);
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );
    showArea();
    await moveSession("a", "w2");
    await moveSession("b", "w2");
    const user = userEvent.setup();
    await user.click(
      await screen.findByRole("button", {
        name: "New terminal with another profile",
      }),
    );
    await user.click(screen.getByRole("menuitem", { name: "Git Bash" }));
    await waitFor(() =>
      expect(root("w1")).toMatchObject({ type: "terminal", profileId: "bash" }),
    );
    useProfileStore.getState().hydrate([]);
    vi.unstubAllGlobals();
  });

  it("does nothing within the same workspace or for a closed one", async () => {
    await moveSession("a", "w1");
    await moveSession("a", "gone");
    expect(saveTwoWorkspaces).not.toHaveBeenCalled();
  });

  it("shows a hidden terminal where it is dropped beside another", async () => {
    await hideSession("b");
    await dropSession({
      status: "dragging",
      source: {
        paneId: "b",
        workspaceId: "w1",
        projectId: "shop",
        pointerId: 1,
        origin: "list",
      },
      over: { kind: "pane", paneId: "a", zone: "left" },
    });
    expect(collectVisibleIds(root("w1"))).toEqual(["b", "a"]);
    expect(workspace("w1").activePaneId).toBe("b");
  });

  it("follows a header that is dropped on another project", async () => {
    await dropSession({
      status: "dragging",
      source: {
        paneId: "a",
        workspaceId: "w1",
        projectId: "shop",
        pointerId: 1,
      },
      over: { kind: "workspace", workspaceId: "w3" },
    });
    expect(useProjectStore.getState().activeProjectId).toBe("blog");
    expect(workspace("w3").activePaneId).toBe("a");
  });
});

it("renames a terminal wherever it is", async () => {
  await renameSession("c", "  Logs ");
  expect(root("w2")).toMatchObject({ titleOverride: "Logs" });
});

describe("going back", () => {
  const here = () => {
    const { activeWorkspaceId } = useWorkspaceStore.getState();
    return activeWorkspaceId && workspace(activeWorkspaceId).activePaneId;
  };
  beforeEach(() => {
    while (previousTerminal()) {
      // What other tests have left.
    }
  });

  it("leads through every terminal to where the user began", async () => {
    await showSession("b");
    await showSession("c");
    await showSession("c");
    expect(here()).toBe("c");
    expect(await goBack()).toBe(true);
    expect(here()).toBe("b");
    expect(await goBack()).toBe(true);
    expect(here()).toBe("a");
    expect(await goBack()).toBe(false);
    expect(here()).toBe("a");
  });

  it("passes over what was closed meanwhile", async () => {
    await showSession("b");
    await showSession("c");
    useWorkspaceStore.setState((state) => ({
      workspaces: state.workspaces.map((item) =>
        item.id === "w1"
          ? { ...item, rootJson: JSON.stringify(row("a", "d")) }
          : item,
      ),
    }));
    expect(await goBack()).toBe(true);
    expect(here()).toBe("a");
  });
});

describe("going to the next waiting terminal", () => {
  const look = (id: string) =>
    useWorkspaceStore.setState((state) => ({
      workspaces: state.workspaces.map((item) =>
        item.id === "w1" ? { ...item, activePaneId: id } : item,
      ),
    }));

  it("finds who needs the user most, but not the terminal in front", () => {
    useAttentionStore.setState({
      windowActive: true,
      waiting: { b: "finished", c: "failed", a: "blocked" },
    });
    expect(nextWaitingSession()).toBe("c");
    useAttentionStore.setState({ waiting: {} });
    expect(nextWaitingSession()).toBeNull();
    useAttentionStore.setState({ windowActive: false, waiting: { a: "blocked" } });
    expect(nextWaitingSession()).toBe("a");
  });

  it("begins with the question that waits longest", () => {
    // Ends the round of the test before.
    nextWaitingSession();
    useAttentionStore.setState({
      windowActive: false,
      waiting: { a: "blocked", b: "failed", c: "blocked" },
      since: { a: 30, b: 10, c: 20 },
    });
    expect([1, 2, 3].map(nextWaitingSession)).toEqual(["c", "a", "b"]);
  });

  it("is not the current one when the command palette asks", () => {
    useAttentionStore.setState({
      windowActive: true,
      waiting: { a: "blocked", b: "finished" },
    });
    render(<OverlayMark />);
    expect(nextWaitingSession()).toBe("b");
    useAttentionStore.setState({ waiting: { a: "blocked" } });
    expect(nextWaitingSession()).toBeNull();
  });

  it("comes to every open question, not back and forth", () => {
    useWorkspaceStore.setState((state) => ({
      workspaces: state.workspaces.map((item) =>
        item.id === "w1"
          ? { ...item, rootJson: JSON.stringify(row("a", "b", "d")) }
          : item,
      ),
    }));
    useAttentionStore.setState({
      windowActive: true,
      waiting: { a: "blocked", b: "blocked", d: "blocked" },
    });
    const visits = ["a"];
    for (let step = 0; step < 5; step += 1) {
      const next = nextWaitingSession()!;
      visits.push(next);
      look(next);
    }
    expect(visits).toEqual(["a", "b", "d", "a", "b", "d"]);
  });
});
