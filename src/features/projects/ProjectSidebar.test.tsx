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
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  resetAttentionForTests,
  useAttentionStore,
} from "@/features/notifications/attention";
import { createTerminalLeaf, type PaneNode } from "@/features/panes/model";
import { usePaneDragStore } from "@/features/panes/paneDragStore";
import { parseRoot } from "@/features/panes/parseRoot";
import { collectTerminalIds, collectVisibleIds } from "@/features/panes/tree";
import { MoveSessionDialog } from "@/features/sessions/MoveSessionDialog";
import { hideSession, showSession } from "@/features/sessions/sessionActions";
import {
  resetSessionMemoryForTests,
  useSessionMemory,
} from "@/features/sessions/sessionMemory";
import { useSettingsStore } from "@/features/settings/settingsStore";
import {
  resetTerminalStoreForTests,
  useTerminalStore,
} from "@/features/terminal/terminalStore";
import { useUiStore } from "@/features/ui/uiStore";
import { useWorkspaceStore } from "@/features/workspaces/workspaceStore";
import type { ProjectRecord, WorkspaceView } from "@/lib/tauri/contracts";
import type { WorkspaceApi } from "@/lib/tauri/workspaces";
import {
  resetCloseRequestStoreForTests,
  useCloseRequestStore,
} from "@/stores/closeRequestStore";
import { ProjectSidebar, type ProjectSidebarProps } from "./ProjectSidebar";
import { useProjectStore } from "./projectStore";

const project = (id: string, displayName: string): ProjectRecord => ({
  id,
  canonicalPath: `/projects/${displayName}`,
  displayName,
  color: "#2dd4bf",
  lastActiveWorkspaceId: null,
  createdAt: 1,
  updatedAt: 1,
});

function workspace(
  id: string,
  projectId: string,
  position: number,
  leaves: PaneNode[],
): WorkspaceView {
  const root: PaneNode | null =
    leaves.length > 1
      ? {
          type: "split",
          id: `${id}-split`,
          direction: "row",
          children: leaves,
          sizes: leaves.map(() => 100 / leaves.length),
        }
      : (leaves[0] ?? null);
  return {
    id,
    projectId,
    name: `Name ${id}`,
    rootJson: root && JSON.stringify(root),
    activePaneId: leaves[0]?.id ?? null,
    position,
    createdAt: 1,
    updatedAt: 1,
    initialized: true,
  };
}

const actions = {
  onWidthChange: vi.fn(),
  onOpenProject: vi.fn(),
  onSelectProject: vi.fn(),
  onCloseProject: vi.fn(),
  onRenameProject: vi.fn(),
  onSelectWorkspace: vi.fn(),
  onCreateWorkspace: vi.fn(),
  onCloseWorkspace: vi.fn(),
  onRenameWorkspace: vi.fn(),
  onMoveWorkspace: vi.fn(),
};

function Sidebar(props: Partial<ProjectSidebarProps>) {
  return (
    <TooltipProvider>
      <MoveSessionDialog
        projects={useProjectStore((s) => s.projects)}
        workspaces={useWorkspaceStore((s) => s.workspaces)}
      />
      <ProjectSidebar
        projects={useProjectStore((s) => s.projects)}
        workspaces={useWorkspaceStore((s) => s.workspaces)}
        activeProjectId={useProjectStore((s) => s.activeProjectId)}
        activeWorkspaceId={useWorkspaceStore((s) => s.activeWorkspaceId)}
        collapsed={useUiStore((s) => s.sidebarCollapsed)}
        width={256}
        {...actions}
        {...props}
      />
    </TooltipProvider>
  );
}
const show = (props: Partial<ProjectSidebarProps> = {}) =>
  render(<Sidebar {...props} />);
const root = (id: string) =>
  parseRoot(useWorkspaceStore.getState().getWorkspace(id)?.rootJson);
const eye = (id: string) => screen.getByTestId(`session-eye-${id}`);
const row = (id: string) => screen.getByTestId(`session-row-${id}`);
/** Once nothing of what the clicks began goes on. */
const settled = () =>
  act(() => new Promise<void>((resolve) => setTimeout(resolve, 20)));

const system = vi.spyOn(navigator, "userAgent", "get");

beforeEach(() => {
  system.mockReturnValue("Macintosh");
  // Tooltips measure themselves.
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  vi.clearAllMocks();
  resetAttentionForTests();
  resetTerminalStoreForTests();
  resetSessionMemoryForTests();
  resetCloseRequestStoreForTests();
  useSettingsStore.setState({ settingsOpen: false });
  usePaneDragStore.getState().endDrag();
  useUiStore.setState({
    sidebarView: "project",
    sidebarCollapsed: false,
    focusedPanes: {},
    keptEmpty: {},
    jira: null,
  });
  const projects = [project("shop", "Shop"), project("blog", "My blog")];
  const api = {
    saveWorkspace: async (record) => record,
    saveTwoWorkspaces: async (a, b) => [a, b],
    setLastActiveWorkspace: async (id: string) =>
      projects.find((item) => item.id === id),
  } as Partial<WorkspaceApi> as WorkspaceApi;
  useProjectStore.getState().setApi(api);
  useWorkspaceStore.getState().setApi(api);
  useProjectStore.setState({ projects, activeProjectId: "shop" });
  useWorkspaceStore.setState({
    activeWorkspaceId: "w1",
    workspaces: [
      workspace("w2", "shop", 1, [createTerminalLeaf("c")]),
      workspace("w1", "shop", 0, [
        createTerminalLeaf("a"),
        createTerminalLeaf("b", { hidden: true }),
      ]),
      workspace("w3", "blog", 0, [createTerminalLeaf("d")]),
    ],
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("the project icons", () => {
  it("start with the bell and name every project", async () => {
    useAttentionStore.setState({ waiting: { c: "blocked", d: "finished" } });
    show();
    const rail = screen.getByRole("navigation", { name: "Projects" });
    expect(
      within(rail)
        .getAllByRole("button")
        .map((item) => item.getAttribute("aria-label")),
    ).toEqual([
      "My agents, 2 terminals are waiting for you",
      "Shop, 1 terminal is waiting for you",
      "My blog, 1 terminal is waiting for you",
      "Open project",
    ]);
    expect(within(rail).getByTestId("rail-waiting-count")).toHaveTextContent(
      "2",
    );
    expect(
      within(rail).getByTestId("project-waiting-shop"),
    ).toHaveTextContent("1");
    expect(within(rail).getByTestId("project-row-blog")).toHaveTextContent(
      /^MB/,
    );
    await userEvent.click(within(rail).getByTestId("project-row-blog"));
    expect(actions.onSelectProject).toHaveBeenCalledWith("blog");
  });

  it("stay when the list is hidden, and the bell brings it back", async () => {
    useUiStore.setState({ sidebarCollapsed: true });
    show();
    expect(screen.queryByRole("complementary")).toBeNull();
    await userEvent.click(screen.getByTestId("rail-waiting"));
    expect(
      screen.getByRole("heading", { name: "My agents" }),
    ).toBeVisible();
    expect(screen.getByText(/^No agent is running/)).toBeVisible();
  });
});

describe("the list of a project", () => {
  it("shows its workspaces in order with hidden terminals included", () => {
    show();
    const list = screen.getByRole("complementary");
    const sections = within(list).getAllByTestId(/^workspace-section-/);
    expect(sections.map((item) => item.dataset.testid)).toEqual([
      "workspace-section-w1",
      "workspace-section-w2",
    ]);
    expect(within(sections[0]!).getByText("2 terminals")).toBeInTheDocument();
    expect(eye("a")).toHaveAttribute("aria-pressed", "true");
    expect(eye("b")).toHaveAttribute("aria-pressed", "false");
    expect(row("a")).toHaveAttribute("aria-current", "true");
    expect(screen.queryByTestId("session-row-d")).toBeNull();
  });

  it("hides and shows a terminal with its eye", async () => {
    show();
    await userEvent.click(eye("a"));
    await waitFor(() => expect(collectVisibleIds(root("w1"))).toEqual([]));
    await userEvent.click(eye("b"));
    await waitFor(() => expect(collectVisibleIds(root("w1"))).toEqual(["b"]));
    expect(eye("b")).toHaveAttribute("aria-pressed", "true");
  });

  it("goes to a terminal in another workspace", async () => {
    show();
    await userEvent.click(row("c"));
    await waitFor(() =>
      expect(useWorkspaceStore.getState().activeWorkspaceId).toBe("w2"),
    );
  });

  describe("with a double click on a terminal", () => {
    const enlarged = (id: string) => useUiStore.getState().focusedPanes[id];

    beforeEach(async () => {
      await showSession("b");
    });

    it("lets it fill the workspace, also in place of another one", async () => {
      show();
      await userEvent.dblClick(row("a"));
      await waitFor(() => expect(enlarged("w1")).toBe("a"));
      await userEvent.dblClick(row("b"));
      await waitFor(() => expect(enlarged("w1")).toBe("b"));
      expect(collectVisibleIds(root("w1"))).toEqual(["a", "b"]);
    });

    it("brings back the others when it fills the workspace already", async () => {
      show();
      await userEvent.dblClick(row("a"));
      await waitFor(() => expect(enlarged("w1")).toBe("a"));
      await userEvent.dblClick(row("a"));
      await waitFor(() => expect(enlarged("w1")).toBeNull());
    });

    it("shows it large to who comes from another workspace", async () => {
      show();
      await userEvent.dblClick(row("a"));
      await waitFor(() => expect(enlarged("w1")).toBe("a"));
      await userEvent.click(row("c"));
      await waitFor(() =>
        expect(useWorkspaceStore.getState().activeWorkspaceId).toBe("w2"),
      );
      await userEvent.dblClick(row("a"));
      await waitFor(() =>
        expect(useWorkspaceStore.getState().activeWorkspaceId).toBe("w1"),
      );
      await settled();
      expect(enlarged("w1")).toBe("a");
    });

    it("shows it large again to who comes from Jira", async () => {
      show();
      await userEvent.dblClick(row("a"));
      await waitFor(() => expect(enlarged("w1")).toBe("a"));
      act(() => useUiStore.getState().openJira());
      await userEvent.dblClick(row("a"));
      await settled();
      expect(useUiStore.getState().jira).toBeNull();
      expect(enlarged("w1")).toBe("a");
    });

    it("shows a hidden one first", async () => {
      await hideSession("b");
      show();
      await userEvent.dblClick(row("b"));
      await waitFor(() => expect(enlarged("w1")).toBe("b"));
      expect(collectVisibleIds(root("w1"))).toEqual(["a", "b"]);
    });

    it("is no second click that ends a drag", async () => {
      show();
      const press = { button: 0, pointerId: 1, clientX: 10, clientY: 10 };
      document.elementFromPoint = () => null;
      fireEvent.click(row("a"), { detail: 1 });
      fireEvent.pointerDown(row("a"), press);
      fireEvent.pointerMove(window, { ...press, clientX: 40 });
      fireEvent.pointerUp(window, press);
      fireEvent.click(row("a"), { detail: 2 });
      fireEvent.dblClick(row("a"), { detail: 2 });
      await settled();
      expect(enlarged("w1")).toBeFalsy();
    });

    it("needs both clicks on the same one, wherever the list has moved", async () => {
      show();
      fireEvent.click(row("c"), { detail: 1 });
      fireEvent.click(row("a"), { detail: 2 });
      fireEvent.dblClick(row("a"), { detail: 2 });
      await waitFor(() =>
        expect(useWorkspaceStore.getState().activeWorkspaceId).toBe("w1"),
      );
      await settled();
      expect(enlarged("w1")).toBeFalsy();
    });

    it("has nothing to do for one that is alone, nor after a single click", async () => {
      show();
      await userEvent.dblClick(row("c"));
      await settled();
      expect(enlarged("w2")).toBeFalsy();
      await userEvent.click(row("a"));
      await settled();
      expect(enlarged("w1")).toBeFalsy();
    });
  });

  describe("of the agents", () => {
    const ui = () => useUiStore.getState();
    /** What fills the workspace whenever something changes while it is open. */
    const watch = () => {
      const seen: unknown[] = [];
      const look = () => {
        const { activeWorkspaceId } = useWorkspaceStore.getState();
        if (activeWorkspaceId === "w1") seen.push(ui().focusedPanes.w1);
      };
      const stops = [useUiStore.subscribe(look), useWorkspaceStore.subscribe(look)];
      return { seen, stop: () => stops.forEach((stop) => stop()) };
    };

    beforeEach(async () => {
      await showSession("b");
      await showSession("c");
      useAttentionStore.setState({
        waiting: { a: "blocked", b: "blocked", c: "blocked" },
      });
      useUiStore.setState({ sidebarView: "waiting" });
    });

    it("shows the one that is clicked alone, never those beside it", async () => {
      show();
      const { seen, stop } = watch();
      await userEvent.click(row("a"));
      await waitFor(() => expect(ui().focusedPanes.w1).toBe("a"));
      await settled();
      await userEvent.click(row("b"));
      await waitFor(() => expect(ui().focusedPanes.w1).toBe("b"));
      await settled();
      stop();
      expect(new Set(seen)).toEqual(new Set(["a", "b"]));
      expect(useWorkspaceStore.getState().getWorkspace("w1")?.activePaneId).toBe("b");
      expect(collectVisibleIds(root("w1"))).toEqual(["a", "b"]);
    });

    it("does so by the keyboard, and for a hidden one", async () => {
      await hideSession("b");
      show();
      row("b").focus();
      await userEvent.keyboard("{Enter}");
      await waitFor(() => expect(ui().focusedPanes.w1).toBe("b"));
      expect(collectVisibleIds(root("w1"))).toEqual(["a", "b"]);
    });

    it("keeps it large after a second click, and has a way back", async () => {
      show();
      await userEvent.click(row("a"));
      await waitFor(() => expect(ui().focusedPanes.w1).toBe("a"));
      await userEvent.click(row("a"));
      await settled();
      expect(ui().focusedPanes.w1).toBe("a");
      await userEvent.dblClick(row("a"));
      await settled();
      expect(ui().focusedPanes.w1).toBeNull();
    });

    describe("while a change is still being saved", () => {
      let release = () => {};
      const large = () => ui().focusedPanes.w1;
      const selected = () =>
        useWorkspaceStore.getState().getWorkspace("w1")?.activePaneId;

      beforeEach(async () => {
        show();
        await userEvent.click(row("a"));
        await waitFor(() => expect(large()).toBe("a"));
        const held = new Promise<void>((resolve) => (release = resolve));
        useWorkspaceStore.getState().setApi({
          saveWorkspace: async (record) => {
            await held;
            return record;
          },
        } as Partial<WorkspaceApi> as WorkspaceApi);
        await userEvent.click(row("b"));
      });

      it("leaves the selected one large behind who goes on", async () => {
        await userEvent.click(row("c"));
        release();
        await waitFor(() =>
          expect(useWorkspaceStore.getState().activeWorkspaceId).toBe("w2"),
        );
        await settled();
        expect([selected(), large()]).toEqual(["b", "b"]);
      });

      it("brings back the others for good after a double click", async () => {
        await userEvent.dblClick(row("a"));
        release();
        await waitFor(() => expect(large()).toBeNull());
        await settled();
        expect([selected(), large()]).toEqual(["a", null]);
      });
    });

    it("gives the keyboard to the terminal after the way back", async () => {
      show();
      render(
        <div data-stopped-terminal="a">
          <button type="button">In the terminal</button>
        </div>,
      );
      const terminal = screen.getByText("In the terminal");
      await userEvent.click(row("a"));
      await waitFor(() => expect(terminal).toHaveFocus());
      await userEvent.dblClick(row("a"));
      await settled();
      expect(ui().focusedPanes.w1).toBeNull();
      expect(terminal).toHaveFocus();
    });
  });

  it("opens a terminal in the workspace of the plus button", async () => {
    show();
    await userEvent.click(screen.getByTestId("add-terminal-w2"));
    await waitFor(() =>
      expect(collectVisibleIds(root("w2"))).toHaveLength(2),
    );
    expect(useWorkspaceStore.getState().activeWorkspaceId).toBe("w2");
  });

  it("names a terminal that did not start, and what others do", () => {
    useSessionMemory.setState({ entries: { b: { title: "Claude · Refunds" } } });
    useTerminalStore.getState().ensureSession("a", "shop");
    useTerminalStore.getState().markRunning("a");
    useAttentionStore.setState({
      waiting: { a: "blocked" },
      programs: { a: { state: "blocked", message: "Run the tests?", since: 0 } },
    });
    show();
    expect(row("b")).toHaveTextContent("Claude · Refunds");
    expect(row("b")).toHaveAttribute("data-state", "notStarted");
    expect(row("a")).toHaveTextContent("Run the tests?");
    act(() => {
      useAttentionStore.setState({
        waiting: {},
        programs: { a: { state: "working", message: null, since: 0 } },
      });
    });
    expect(row("a")).toHaveAttribute("data-state", "working");
  });

  it("moves with the arrow keys from row to row", async () => {
    show();
    screen.getByTestId("workspace-tree-item-w1").focus();
    await userEvent.keyboard("{ArrowDown}{ArrowDown}");
    expect(row("b")).toHaveFocus();
    await userEvent.keyboard("{ArrowUp}");
    expect(row("a")).toHaveFocus();
  });
});

describe("the menu of a workspace", () => {
  const choose = async (id: string, item: string) => {
    fireEvent.contextMenu(screen.getByTestId(`workspace-tree-item-${id}`));
    await userEvent.click(await screen.findByRole("menuitem", { name: item }));
  };

  it("stops all its terminals after a question", async () => {
    show();
    await choose("w1", "Stop all terminals…");
    expect(useCloseRequestStore.getState().request).toMatchObject({
      kind: "workspace",
      workspaceId: "w1",
      name: "Name w1",
      terminalIds: collectTerminalIds(root("w1")),
      stops: true,
    });
    expect(actions.onCloseWorkspace).not.toHaveBeenCalled();
  });

  it("closes it with all its terminals", async () => {
    show();
    await choose("w1", "Close workspace…");
    expect(actions.onCloseWorkspace).toHaveBeenCalledExactlyOnceWith("w1");
  });
});

describe("the menu of a terminal", () => {
  const choose = async (id: string, item: string) => {
    fireEvent.contextMenu(row(id));
    await userEvent.click(await screen.findByRole("menuitem", { name: item }));
  };

  it("stops one after a question, and goes on with it", async () => {
    show();
    await choose("a", "Stop…");
    expect(useCloseRequestStore.getState().request).toMatchObject({
      kind: "terminal",
      sessionId: "a",
      stops: true,
    });
    act(() => useSessionMemory.setState({ entries: { b: { stopped: true } } }));
    expect(row("b")).toHaveAttribute("data-state", "stopped");
    await choose("b", "Continue");
    // It is on screen before its shell starts.
    await waitFor(() =>
      expect(useTerminalStore.getState().sessions.b?.status).toBe("starting"),
    );
    expect(collectVisibleIds(root("w1"))).toContain("b");
  });

  it("asks before it closes", async () => {
    show();
    await choose("a", "Close…");
    expect(useCloseRequestStore.getState().request).toMatchObject({
      kind: "terminal",
      sessionId: "a",
    });
  });

  it("renames", async () => {
    show();
    await choose("a", "Rename…");
    const input = await screen.findByRole("textbox", { name: "Terminal name" });
    await userEvent.clear(input);
    await userEvent.type(input, "Server{Enter}");
    await waitFor(() => expect(row("a")).toHaveTextContent("Server"));
  });

  it("moves without a drag", async () => {
    show();
    await choose("b", "Move…");
    const dialog = await screen.findByRole("dialog");
    expect(
      within(dialog).getByRole("button", { name: /Name w1/ }),
    ).toBeDisabled();
    await userEvent.click(
      within(dialog).getByRole("button", { name: "Name w3" }),
    );
    await waitFor(() =>
      expect(collectTerminalIds(root("w3"))).toEqual(["d", "b"]),
    );
    expect(collectVisibleIds(root("w3"))).toEqual(["d"]);
  });
});

describe("the agents behind the bell", () => {
  const groups = () =>
    screen.getAllByRole("region").map((group) => [
      group.getAttribute("aria-label"),
      within(group)
        .queryAllByTestId(/^session-row-/)
        .map((item) => item.dataset.testid?.replace("session-row-", "")),
    ]);
  const runs = (id: string, program: string) => {
    useTerminalStore.getState().ensureSession(id, "shop");
    useTerminalStore.getState().markRunning(id);
    useTerminalStore.getState().setForegroundProcessTitle(id, program);
  };

  it("show who waits in every project, with the question and since when", async () => {
    // The clock of the page can be some seconds behind.
    const minutes = (count: number) => Date.now() - (count + 0.5) * 60_000;
    useAttentionStore.setState({
      waiting: { a: "finished", c: "blocked", d: "blocked", b: "failed" },
      since: { a: minutes(600), b: minutes(500), c: minutes(4), d: minutes(125) },
      programs: {
        a: { state: "finished", message: "All tests pass", since: minutes(600) },
        c: { state: "blocked", message: "Restart it?", since: minutes(4) },
      },
    });
    useUiStore.setState({ sidebarView: "waiting" });
    show();
    expect(groups()).toEqual([
      ["Waiting for you", ["d", "c", "b"]],
      ["Finished, not looked at yet", ["a"]],
    ]);
    expect(row("c")).toHaveTextContent("Restart it?4 min·Shop");
    expect(row("d")).toHaveTextContent("Waiting for your answer2 hr·My blog");
    expect(row("a")).toHaveTextContent("All tests pass10 hr·Shop");
    // Open only for what is on screen now.
    expect(eye("a")).toHaveAttribute("aria-pressed", "true");
    expect(eye("c")).toHaveAttribute("aria-pressed", "false");
    await userEvent.click(row("d"));
    await waitFor(() =>
      expect(useProjectStore.getState().activeProjectId).toBe("blog"),
    );
    expect(useUiStore.getState().sidebarView).toBe("waiting");
  });

  it("are only counted while they need nothing", async () => {
    runs("a", "Claude Code");
    runs("b", "Codex");
    runs("c", "Claude Code");
    useAttentionStore.setState({
      programs: {
        a: { state: "working", message: null, since: 2 },
        c: { state: "finished", message: "Merged it", since: 3 },
        d: { state: "working", message: null, since: 1 },
      },
    });
    useUiStore.setState({ sidebarView: "waiting" });
    show();
    expect(screen.getByText("Nothing is waiting for you.")).toBeVisible();
    expect(groups()).toEqual([
      ["2 working", []],
      ["1 idle", []],
      ["1 does not say what it does", []],
    ]);
    const working = screen.getByRole("button", { name: "2 working" });
    expect(working).toHaveAttribute("aria-expanded", "false");
    await userEvent.click(working);
    expect(groups()[0]).toEqual(["2 working", ["d", "a"]]);
    await userEvent.keyboard("{ArrowDown}");
    expect(row("d")).toHaveFocus();
    await userEvent.keyboard("{ArrowDown}");
    expect(row("a")).toHaveFocus();
    await userEvent.keyboard("{ArrowDown}");
    expect(screen.getByRole("button", { name: "1 idle" })).toHaveFocus();
    await userEvent.keyboard("{ArrowUp}{ArrowUp}");
    expect(row("d")).toHaveFocus();
    await userEvent.click(screen.getByRole("button", { name: "1 idle" }));
    expect(row("c")).toHaveTextContent("Merged it");
    expect(row("c")).toHaveAttribute("data-state", "idle");
    await userEvent.click(
      screen.getByRole("button", { name: "1 does not say what it does" }),
    );
    expect(row("b")).toHaveAttribute("title", "Codex · State unknown");
  });

  it("are listed when only their reports tell that they run", () => {
    useAttentionStore.setState({
      programs: { a: { state: "idle", message: null, since: 1 } },
    });
    useUiStore.setState({ sidebarView: "waiting" });
    show();
    expect(groups()).toEqual([["1 idle", []]]);
  });

  it("keep the keyboard in the list when one is put off", async () => {
    useAttentionStore.setState({
      waiting: { a: "blocked", b: "failed" },
      since: { a: 5, b: 6 },
    });
    useUiStore.setState({ sidebarView: "waiting" });
    show();
    screen.getByTestId("session-snooze-a").focus();
    await userEvent.keyboard("{Enter}");
    expect(row("b")).toHaveFocus();
    // It still says why it was there.
    await userEvent.click(screen.getByRole("button", { name: "1 put off" }));
    expect(row("a")).toHaveAttribute("data-state", "blocked");
  });

  it("can be put off, and brought back", async () => {
    useAttentionStore.setState({ waiting: { a: "blocked" }, since: { a: 5 } });
    useUiStore.setState({ sidebarView: "waiting" });
    show();
    await userEvent.click(screen.getByTestId("session-snooze-a"));
    expect(groups()).toEqual([["1 put off", []]]);
    expect(screen.queryByTestId("rail-waiting-count")).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "1 put off" }));
    await userEvent.click(screen.getByTestId("session-snooze-a"));
    expect(groups()).toEqual([["Waiting for you", ["a"]]]);
    expect(useAttentionStore.getState().since).toEqual({ a: 5 });
  });
});

describe("what a Claude asks", () => {
  const runs = (id: string, program: string) => {
    const store = useTerminalStore.getState();
    store.ensureSession(id, "shop");
    store.setForegroundProcessTitle(id, program);
  };
  const answer = () => screen.queryByRole("button", { name: "Answer questions" });
  const opened = () => useUiStore.getState().questions;
  beforeEach(() => {
    useUiStore.setState({ sidebarView: "waiting", questions: null });
    useAttentionStore.setState({ waiting: { a: "blocked", b: "blocked" } });
  });
  afterEach(() => useUiStore.setState({ questions: null }));

  it("can be answered from the list, unless it was put off", async () => {
    runs("a", "Claude Code");
    runs("b", "Codex");
    show();
    await userEvent.click(answer()!);
    expect(opened()).toEqual({ first: null });
    await userEvent.click(screen.getByTestId("session-snooze-a"));
    expect(answer()).toBeNull();
  });

  it("is no question while another program waits", () => {
    runs("b", "Codex");
    show();
    expect(answer()).toBeNull();
  });

  it("can be answered from the menu of its terminal", async () => {
    runs("a", "Claude Code");
    runs("b", "Codex");
    show();
    fireEvent.contextMenu(row("b"));
    await screen.findByRole("menuitem", { name: "Close…" });
    expect(
      screen.queryByRole("menuitem", { name: "Answer the question" }),
    ).toBeNull();
    await userEvent.keyboard("{Escape}");
    fireEvent.contextMenu(row("a"));
    await userEvent.click(
      await screen.findByRole("menuitem", { name: "Answer the question" }),
    );
    expect(opened()).toEqual({ first: "a" });
  });
});

describe("dragging a row", () => {
  const drag = (id: string, over: Element | null) => {
    document.elementFromPoint = () => over;
    fireEvent.pointerDown(row(id), {
      button: 0,
      pointerId: 1,
      clientX: 10,
      clientY: 10,
    });
    fireEvent.pointerMove(window, { pointerId: 1, clientX: 40, clientY: 40 });
  };
  const drop = (id: string) => {
    fireEvent.pointerUp(window, { pointerId: 1, clientX: 40, clientY: 40 });
    fireEvent.click(row(id));
  };

  it("moves it to a workspace and does not open it", async () => {
    show();
    drag("a", screen.getByTestId("workspace-section-w2"));
    drop("a");
    await waitFor(() =>
      expect(collectTerminalIds(root("w2"))).toEqual(["c", "a"]),
    );
    expect(useWorkspaceStore.getState().activeWorkspaceId).toBe("w1");
    expect(usePaneDragStore.getState().drag.status).toBe("idle");
  });

  it("moves it to the last workspace of a project", async () => {
    show();
    drag("a", screen.getByTestId("project-row-blog"));
    drop("a");
    await waitFor(() =>
      expect(collectTerminalIds(root("w3"))).toEqual(["d", "a"]),
    );
  });

  it("is given up with Escape", async () => {
    show();
    drag("c", screen.getByTestId("workspace-section-w1"));
    fireEvent.keyDown(window, { key: "Escape" });
    drop("c");
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(collectTerminalIds(root("w2"))).toEqual(["c"]);
    expect(useWorkspaceStore.getState().activeWorkspaceId).toBe("w1");
  });

  it("does not take a later click after it was given up", async () => {
    show();
    drag("a", screen.getByTestId("workspace-section-w2"));
    fireEvent.keyDown(window, { key: "Escape" });
    fireEvent.pointerCancel(window, { pointerId: 1 });
    fireEvent.pointerUp(window, { pointerId: 2 });
    fireEvent.click(row("c"));
    await waitFor(() =>
      expect(useWorkspaceStore.getState().activeWorkspaceId).toBe("w2"),
    );
  });

  it("stays a click without movement", async () => {
    show();
    fireEvent.pointerDown(row("c"), { button: 0, pointerId: 1 });
    fireEvent.pointerUp(window, { pointerId: 1 });
    fireEvent.click(row("c"));
    await waitFor(() =>
      expect(useWorkspaceStore.getState().activeWorkspaceId).toBe("w2"),
    );
  });
});

it("resizes the list within its limits", () => {
  show();
  const handle = screen.getByRole("separator", {
    name: "Resize project sidebar",
  });
  fireEvent.pointerDown(handle, { clientX: 256, pointerId: 1 });
  fireEvent.pointerMove(window, { clientX: 420, pointerId: 1 });
  fireEvent.pointerUp(window, { pointerId: 1 });
  expect(actions.onWidthChange).toHaveBeenLastCalledWith(360);
});
