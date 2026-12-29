import { usePaneDragStore } from "./paneDragStore";
import {
  act,
  cleanup,
  fireEvent,
  render as renderAlone,
  screen,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { ProfileRecord } from "@/lib/tauri/contracts";
import { useProfileStore } from "@/features/profiles/profileStore";
import { resetDefaultTerminalRuntimeRegistryForTests } from "@/features/terminal/runtime";
import {
  resetTerminalStoreForTests,
  useTerminalStore,
} from "@/features/terminal/terminalStore";
import { resetJiraStoreForTests, useJiraStore } from "@/features/jira/jiraStore";
import { useSessionMemory } from "@/features/sessions/sessionMemory";
import { useSettingsStore } from "@/features/settings/settingsStore";
import { useUiStore } from "@/features/ui/uiStore";
import { whoHasKeyboard } from "@/lib/utils/keyboardPlace";
import {
  jiraContext,
  jiraIssue,
  jiraPage,
  jiraRow,
  OTHER_SITE,
} from "@/test/jiraApi";
import { stubTerminal } from "@/test/terminalRuntime";
import { PaneTree, type PaneTreeProps } from "./PaneTree";
import {
  createTerminalLeaf,
  type PaneNode,
  type SplitContainer,
} from "./model";
import { collectTerminalIds } from "./tree";

vi.mock("@/features/terminal/TerminalPane", () => ({
  TerminalPane: ({ sessionId }: { sessionId: string }) => (
    <div data-testid={`terminal-${sessionId}`}>terminal:{sessionId}</div>
  ),
}));

const { pasteClipboard } = vi.hoisted(() => ({ pasteClipboard: vi.fn() }));
vi.mock("@/features/terminal/paste", () => ({ pasteClipboard }));

const render = (ui: ReactNode) =>
  renderAlone(ui, { wrapper: TooltipProvider });

function profile(overrides: Partial<ProfileRecord> = {}): ProfileRecord {
  return {
    id: "default",
    name: "Zsh",
    executable: null,
    argsJson: "[]",
    envJson: "{}",
    cwdOverride: null,
    isDefault: true,
    ...overrides,
  };
}

beforeEach(() => {
  useProfileStore.getState().hydrate([
    profile(),
    profile({ id: "fish", name: "Fish", isDefault: false }),
  ]);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  useUiStore.setState({ shownInfo: {} });
  resetDefaultTerminalRuntimeRegistryForTests();
  useProfileStore.getState().hydrate([]);
});

function split(
  id: string,
  direction: "row" | "column",
  children: PaneNode[],
  sizes?: number[],
): SplitContainer {
  return {
    type: "split",
    id,
    direction,
    children,
    sizes: sizes ?? children.map(() => 100 / children.length),
  };
}

/** Reports the layout that a requested change leads to. */
function applyTo(
  root: PaneNode,
  onTreeChange: (next: PaneNode, options?: { activePaneId?: string }) => void,
): PaneTreeProps["onTreeChange"] {
  return (change, options) => {
    const next = change(root);
    if (!next.ok) throw new Error(next.error);
    onTreeChange(next.value, options);
  };
}

describe("the issue that a terminal works on", () => {
  const jira = {
    site: "https://example.atlassian.net",
    key: "ABC-1",
    title: "Refund twice",
  };
  const openJira = vi.fn();
  const chip = () =>
    screen.queryByRole("button", { name: "Open the issue: ABC-1 Refund twice" });
  const show = () =>
    render(
      <PaneTree
        root={createTerminalLeaf("t1", { titleOverride: "Refunds" })}
        projectId="p1"
        workspaceId="ws-1"
        onTreeChange={() => undefined}
      />,
    );
  beforeEach(() => {
    openJira.mockReset();
    useUiStore.setState({ openJira });
    resetJiraStoreForTests();
    useSessionMemory.setState({ entries: { t1: { jira } } });
  });
  afterEach(() => {
    useUiStore.setState(useUiStore.getInitialState());
    useSessionMemory.setState({ entries: {} });
    resetJiraStoreForTests();
  });

  it("stands beside its name and opens in Jira", async () => {
    show();
    // Nothing is known of it but this, as Jira was not open yet.
    expect(chip()).toHaveTextContent("ABC-1 Refund twice");
    expect(chip()!.querySelector("[data-sign]")).toHaveAttribute(
      "data-sign",
      "other",
    );
    const was = document.createElement("input");
    document.body.append(was);
    was.focus();
    await userEvent.click(chip()!);
    expect(openJira).toHaveBeenCalledExactlyOnceWith({
      site: jira.site,
      key: "ABC-1",
    });
    // The terminal keeps the keyboard until Jira takes it, and gets it back.
    expect(was).toHaveFocus();
    was.remove();
    expect(screen.queryByRole("dialog")).toBeNull();
    act(() => useSessionMemory.setState({ entries: { t1: { title: "x" } } }));
    expect(chip()).toBeNull();
  });

  it("is offered where the user sees the name that has its key", () => {
    useSessionMemory.setState({ entries: {} });
    useSettingsStore.setState({
      jiraProjects: { site: jira.site, codes: ["ABC"] },
    });
    const root = split("s", "row", [
      createTerminalLeaf("t1", { titleOverride: "ABC-1" }),
      createTerminalLeaf("t2", { titleOverride: "ABC-2" }),
    ]);
    const tree = (props: Partial<PaneTreeProps>) => (
      <PaneTree
        root={root}
        projectId="p1"
        workspaceId="ws-1"
        onTreeChange={() => undefined}
        {...props}
      />
    );
    const offers = () =>
      screen
        .queryAllByRole("button", { name: /^Link this terminal/, hidden: true })
        .map((button) => button.textContent);
    const { rerender } = render(tree({}));
    expect(offers()).toEqual(["ABC-1?", "ABC-2?"]);
    // One is large, so nobody sees the other.
    rerender(tree({ focusedPaneId: "t2" }));
    expect(offers()).toEqual(["ABC-2?"]);
    rerender(tree({ isShown: false }));
    expect(offers()).toEqual([]);
    useSettingsStore.setState(useSettingsStore.getInitialState());
  });

  it("has the sign of its type once that was read from the same site", () => {
    show();
    const sign = () =>
      chip()!.querySelector<SVGElement>("[data-sign]")!.dataset.sign;
    const pages = {
      team: {
        value: {
          ...jiraPage(),
          rows: [jiraRow("ABC-1", { issueType: "Bug" })],
        },
        at: 1,
      },
    };
    act(() => useJiraStore.setState({ context: jiraContext(), pages }));
    expect(sign()).toBe("bug");
    act(() =>
      useJiraStore.setState({
        detail: { value: jiraIssue("ABC-1", { issueType: "Epic" }), at: 2 },
      }),
    );
    expect(sign()).toBe("epic");
    act(() => useJiraStore.setState({ context: jiraContext(2, OTHER_SITE) }));
    expect(sign()).toBe("other");
  });
});

describe("PaneTree", () => {
  it("renders a single terminal leaf with stable key/id", () => {
    const root = createTerminalLeaf("t-only");
    render(
      <PaneTree root={root} projectId="p1" workspaceId="ws-1" onTreeChange={() => undefined} />,
    );
    expect(screen.getByTestId("terminal-t-only")).toBeTruthy();
    expect(screen.getByTestId("pane-leaf-t-only")).toBeTruthy();
  });

  it.each(["Escape", "unmount"])("ends a header drag on %s", (how) => {
    const { unmount } = render(
      <PaneTree
        root={createTerminalLeaf("t-drag")}
        projectId="p1"
        workspaceId="ws-1"
        onTreeChange={() => undefined}
      />,
    );
    fireEvent.pointerDown(screen.getByTestId("pane-drag-handle-t-drag"), {
      button: 0,
      pointerId: 1,
    });
    expect(usePaneDragStore.getState().drag.status).toBe("dragging");
    if (how === "Escape") fireEvent.keyDown(window, { key: "Escape" });
    else unmount();
    expect(usePaneDragStore.getState().drag.status).toBe("idle");
  });

  it("gets the keyboard with a click into it, not into what it opened", () => {
    // What shows the text beside the pane needs it.
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );
    const focus = vi.fn();
    stubTerminal("t1", focus);
    const onActivatePane = vi.fn();
    useUiStore.setState({ shownInfo: { t1: true } });
    render(
      <>
        <input aria-label="elsewhere" />
        <PaneTree
          root={createTerminalLeaf("t1")}
          activePaneId="t1"
          projectId="p1"
          workspaceId="ws-1"
          onTreeChange={() => undefined}
          onActivatePane={onActivatePane}
        />
      </>,
    );
    const elsewhere = screen.getByRole("textbox", { name: "elsewhere" });
    elsewhere.focus();
    const info = document.querySelector("[data-slot=tooltip-content]")!;
    expect(fireEvent.mouseDown(info)).toBe(true);
    expect(focus).not.toHaveBeenCalled();
    elsewhere.blur();
    expect(whoHasKeyboard()).toBe(elsewhere);

    const pane = screen.getByTestId("pane-leaf-t1");
    const button = screen.getByRole("button", { name: "Close terminal" });
    expect(fireEvent.mouseDown(button)).toBe(true);
    expect(focus).not.toHaveBeenCalled();
    expect(whoHasKeyboard()).toBe(pane);

    expect(fireEvent.mouseDown(button.parentElement!)).toBe(false);
    expect(focus).toHaveBeenCalledOnce();
  });

  it("renames a terminal from its pane header", async () => {
    const user = userEvent.setup();
    const onTreeChange = vi.fn();
    const root = createTerminalLeaf("terminal-1", {
      titleOverride: "Logs",
    });

    render(
      <PaneTree
        root={root}
        projectId="p1"
        workspaceId="ws-1"
        onTreeChange={applyTo(root, onTreeChange)}
      />,
    );

    await user.click(
      screen.getByRole("button", { name: "Rename terminal: Logs" }),
    );

    const nameInput = screen.getByRole("textbox", { name: "Terminal name" });
    expect(nameInput).toHaveValue("Logs");

    await user.clear(nameInput);
    await user.type(nameInput, "Build");
    await user.click(screen.getByRole("button", { name: "Save" }));

    expect(onTreeChange).toHaveBeenCalledOnce();
    expect(onTreeChange.mock.calls[0]?.[0]).toMatchObject({
      type: "terminal",
      id: "terminal-1",
      titleOverride: "Build",
    });
  });

  it("recursively renders nested horizontal and vertical splits", () => {
    const root = split(
      "s-root",
      "row",
      [
        createTerminalLeaf("t-a"),
        split(
          "s-nested",
          "column",
          [createTerminalLeaf("t-b"), createTerminalLeaf("t-c")],
          [40, 60],
        ),
      ],
      [30, 70],
    );

    render(
      <PaneTree root={root} projectId="p1" workspaceId="ws-1" onTreeChange={() => undefined} />,
    );

    expect(screen.getByTestId("terminal-t-a")).toBeTruthy();
    expect(screen.getByTestId("terminal-t-b")).toBeTruthy();
    expect(screen.getByTestId("terminal-t-c")).toBeTruthy();
    expect(screen.getByTestId("pane-split-s-root")).toHaveAttribute(
      "data-direction",
      "row",
    );
    expect(screen.getByTestId("pane-split-s-nested")).toHaveAttribute(
      "data-direction",
      "column",
    );
  });

  it("keeps stable terminal keys when sibling is closed", () => {
    const withSibling = split("s1", "row", [
      createTerminalLeaf("t-keep"),
      createTerminalLeaf("t-gone"),
    ]);
    const onlyKeep = createTerminalLeaf("t-keep");
    const onTreeChange = vi.fn();

    const { rerender } = render(
      <PaneTree
        root={withSibling}
        projectId="p1" workspaceId="ws-1"
        onTreeChange={applyTo(withSibling, onTreeChange)}
      />,
    );
    expect(screen.getByTestId("terminal-t-keep")).toBeTruthy();
    expect(screen.getByTestId("terminal-t-gone")).toBeTruthy();

    rerender(
      <PaneTree root={onlyKeep} projectId="p1" workspaceId="ws-1" onTreeChange={applyTo(onlyKeep, onTreeChange)} />,
    );
    expect(screen.getByTestId("terminal-t-keep")).toBeTruthy();
    expect(screen.queryByTestId("terminal-t-gone")).toBeNull();
  });

  it("does not collapse a one-child split container", () => {
    const root = split("s-one", "row", [createTerminalLeaf("t-solo")], [100]);
    render(
      <PaneTree root={root} projectId="p1" workspaceId="ws-1" onTreeChange={() => undefined} />,
    );
    expect(screen.getByTestId("pane-split-s-one")).toBeTruthy();
    expect(screen.getByTestId("terminal-t-solo")).toBeTruthy();
  });

  it("resizes with pointer capture and persists normalized sizes on pointer-up", () => {
    const root = split(
      "s-resize",
      "row",
      [createTerminalLeaf("t-left"), createTerminalLeaf("t-right")],
      [50, 50],
    );
    const onTreeChange = vi.fn();

    render(
      <div style={{ width: 400, height: 200 }}>
        <PaneTree root={root} projectId="p1" workspaceId="ws-1" onTreeChange={applyTo(root, onTreeChange)} />
      </div>,
    );

    const container = screen.getByTestId("pane-split-s-resize");
    Object.defineProperty(container, "getBoundingClientRect", {
      value: () => ({
        left: 0,
        top: 0,
        width: 400,
        height: 200,
        right: 400,
        bottom: 200,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      }),
    });

    const divider = screen.getByTestId("pane-divider-s-resize-0");
    fireEvent.pointerDown(divider, {
      clientX: 200,
      clientY: 100,
      pointerId: 1,
      button: 0,
    });

    const overlay = screen.getByTestId("pane-drag-overlay-s-resize");
    fireEvent.pointerMove(overlay, {
      clientX: 120,
      clientY: 100,
      pointerId: 1,
    });
    expect(onTreeChange).not.toHaveBeenCalled();

    fireEvent.pointerUp(overlay, {
      clientX: 120,
      clientY: 100,
      pointerId: 1,
    });

    expect(onTreeChange).toHaveBeenCalledTimes(1);
    const next = onTreeChange.mock.calls[0]![0] as SplitContainer;
    expect(next.type).toBe("split");
    expect(next.id).toBe("s-resize");
    expect(next.sizes).toHaveLength(2);
    expect(next.sizes[0]! + next.sizes[1]!).toBeCloseTo(100, 5);
    expect(next.sizes[0]).toBeCloseTo(30, 0);
    expect(next.sizes[1]).toBeCloseTo(70, 0);
  });

  it("resizes while the pressed divider keeps the pointer", () => {
    const root = split(
      "s-held",
      "row",
      [createTerminalLeaf("t-a"), createTerminalLeaf("t-b")],
      [50, 50],
    );
    const onTreeChange = vi.fn();
    render(
      <PaneTree
        root={root}
        projectId="p1"
        workspaceId="ws-1"
        onTreeChange={applyTo(root, onTreeChange)}
      />,
    );
    Object.defineProperty(
      screen.getByTestId("pane-split-s-held"),
      "getBoundingClientRect",
      { value: () => ({ left: 0, top: 0, width: 400, height: 200 }) },
    );
    const divider = screen.getByTestId("pane-divider-s-held-0");
    fireEvent.pointerDown(divider, { clientX: 200, pointerId: 1, button: 0 });
    fireEvent.pointerMove(divider, { clientX: 40, pointerId: 2 });
    fireEvent.pointerMove(divider, { clientX: 120, pointerId: 1 });
    fireEvent.pointerUp(divider, { clientX: 120, pointerId: 1 });
    expect(onTreeChange).toHaveBeenCalledOnce();
    const next = onTreeChange.mock.calls[0]![0] as SplitContainer;
    expect(next.sizes[0]).toBeCloseTo(30, 0);
    expect(screen.queryByTestId("pane-drag-overlay-s-held")).toBeNull();
  });

  it("selects the pane whose terminal gets the keyboard", () => {
    const onActivatePane = vi.fn();
    render(
      <PaneTree
        root={split("s-keys", "row", [
          createTerminalLeaf("t-a"),
          createTerminalLeaf("t-b"),
        ])}
        projectId="p1"
        workspaceId="ws-1"
        activePaneId="t-a"
        onTreeChange={vi.fn()}
        onActivatePane={onActivatePane}
      />,
    );
    const terminal = document.createElement("div");
    terminal.className = "xterm";
    const input = terminal.appendChild(document.createElement("textarea"));
    screen.getByTestId("pane-leaf-t-b").append(terminal);
    act(() => screen.getByTestId("split-pane-h-t-b").focus());
    expect(onActivatePane).not.toHaveBeenCalled();
    act(() => input.focus());
    expect(onActivatePane).toHaveBeenCalledExactlyOnceWith("t-b");
  });

  it("clamps resize so no pane shrinks below minimum percentage", () => {
    const root = split(
      "s-min",
      "row",
      [createTerminalLeaf("t1"), createTerminalLeaf("t2")],
      [50, 50],
    );
    const onTreeChange = vi.fn();

    render(
      <div style={{ width: 400, height: 200 }}>
        <PaneTree root={root} projectId="p1" workspaceId="ws-1" onTreeChange={applyTo(root, onTreeChange)} />
      </div>,
    );

    const container = screen.getByTestId("pane-split-s-min");
    Object.defineProperty(container, "getBoundingClientRect", {
      value: () => ({
        left: 0,
        top: 0,
        width: 400,
        height: 200,
        right: 400,
        bottom: 200,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      }),
    });

    const divider = screen.getByTestId("pane-divider-s-min-0");
    fireEvent.pointerDown(divider, {
      clientX: 200,
      clientY: 100,
      pointerId: 1,
      button: 0,
    });
    const overlay = screen.getByTestId("pane-drag-overlay-s-min");
    fireEvent.pointerMove(overlay, {
      clientX: 0,
      clientY: 100,
      pointerId: 1,
    });
    fireEvent.pointerUp(overlay, {
      clientX: 0,
      clientY: 100,
      pointerId: 1,
    });

    const next = onTreeChange.mock.calls[0]![0] as SplitContainer;
    expect(next.sizes[0]).toBeGreaterThanOrEqual(20 - 0.01);
    expect(next.sizes[1]).toBeLessThanOrEqual(80 + 0.01);
  });

  it("resizes vertical column splits using clientY", () => {
    const root = split(
      "s-col",
      "column",
      [createTerminalLeaf("t-top"), createTerminalLeaf("t-bot")],
      [50, 50],
    );
    const onTreeChange = vi.fn();

    render(
      <div style={{ width: 200, height: 400 }}>
        <PaneTree root={root} projectId="p1" workspaceId="ws-1" onTreeChange={applyTo(root, onTreeChange)} />
      </div>,
    );

    const container = screen.getByTestId("pane-split-s-col");
    Object.defineProperty(container, "getBoundingClientRect", {
      value: () => ({
        left: 0,
        top: 0,
        width: 200,
        height: 400,
        right: 200,
        bottom: 400,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      }),
    });

    const divider = screen.getByTestId("pane-divider-s-col-0");
    fireEvent.pointerDown(divider, {
      clientX: 100,
      clientY: 200,
      pointerId: 1,
      button: 0,
    });
    const overlay = screen.getByTestId("pane-drag-overlay-s-col");
    fireEvent.pointerMove(overlay, {
      clientX: 100,
      clientY: 100,
      pointerId: 1,
    });
    fireEvent.pointerUp(overlay, {
      clientX: 100,
      clientY: 100,
      pointerId: 1,
    });

    const next = onTreeChange.mock.calls[0]![0] as SplitContainer;
    expect(next.direction).toBe("column");
    expect(next.sizes[0]! + next.sizes[1]!).toBeCloseTo(100, 5);
    expect(next.sizes[0]).toBeCloseTo(25, 0);
  });

  it("pins a profile from the context menu", async () => {
    const onTreeChange = vi.fn();
    const root = createTerminalLeaf("terminal-1");

    render(
      <PaneTree
        root={root}
        projectId="p1"
        workspaceId="ws-1"
        onTreeChange={applyTo(root, onTreeChange)}
      />,
    );

    // Only the menu tells which one it is.
    expect(screen.queryByText("Zsh")).toBeNull();
    fireEvent.contextMenu(screen.getByTestId("pane-leaf-terminal-1"));
    fireEvent.click(await screen.findByText("Profile"));
    fireEvent.click(await screen.findByText("Fish"));

    expect(onTreeChange).toHaveBeenCalled();
    expect(onTreeChange.mock.calls.at(-1)?.[0]).toMatchObject({
      type: "terminal",
      id: "terminal-1",
      profileId: "fish",
    });
  });

  describe("focus rendering", () => {
    const focusRoot = () =>
      split("s-root", "row", [
        createTerminalLeaf("t-a"),
        split("s-nested", "column", [
          createTerminalLeaf("t-b"),
          createTerminalLeaf("t-c"),
        ]),
      ]);

    it("hides regions not containing the focused leaf and drops dividers", () => {
      render(
        <PaneTree
          root={focusRoot()}
          projectId="p1"
          workspaceId="ws-1"
          focusedPaneId="t-c"
          onTreeChange={() => undefined}
        />,
      );

      // class token check (not string includes — avoids matching overflow-hidden)
      expect(screen.getByTestId("pane-region-t-a")).toHaveClass("hidden");
      expect(screen.getByTestId("pane-region-t-b")).toHaveClass("hidden");
      expect(screen.getByTestId("pane-region-t-c")).not.toHaveClass("hidden");
      expect(screen.getByTestId("pane-region-s-nested")).not.toHaveClass(
        "hidden",
      );
      // hidden panes stay mounted (no unmount, PTY-safe)
      expect(screen.getByTestId("terminal-t-a")).toBeTruthy();
      expect(screen.getByTestId("terminal-t-b")).toBeTruthy();
      // no dividers while focused
      expect(
        document.querySelectorAll("[data-testid^='pane-divider']"),
      ).toHaveLength(0);
    });

    it("renders the normal layout when focusedPaneId is stale", () => {
      render(
        <PaneTree
          root={focusRoot()}
          projectId="p1"
          workspaceId="ws-1"
          focusedPaneId="gone"
          onTreeChange={() => undefined}
        />,
      );
      expect(screen.getByTestId("pane-region-t-a")).not.toHaveClass("hidden");
      expect(
        document.querySelectorAll("[data-testid^='pane-divider']").length,
      ).toBeGreaterThan(0);
    });
  });

  describe("pane header split buttons", () => {
    it("splits this pane horizontally and reports the new pane as active in one call", async () => {
      const user = userEvent.setup();
      const onTreeChange = vi.fn();
      const root = split("s-root", "row", [
        createTerminalLeaf("t-a"),
        createTerminalLeaf("t-b"),
      ]);

      render(
        <PaneTree
          root={root}
          projectId="p1"
          workspaceId="ws-1"
          onTreeChange={applyTo(root, onTreeChange)}
        />,
      );

      await user.click(screen.getByTestId("split-pane-h-t-b"));

      expect(onTreeChange).toHaveBeenCalledOnce();
      const [nextRoot, options] = onTreeChange.mock.calls[0]!;
      const ids = collectTerminalIds(nextRoot);
      expect(ids).toHaveLength(3);
      expect(options?.activePaneId).toBeTruthy();
      expect(ids).toContain(options!.activePaneId);
    });

    it("splits this pane vertically (column direction)", async () => {
      const user = userEvent.setup();
      const onTreeChange = vi.fn();
      const root = split("s-root", "row", [
        createTerminalLeaf("t-a"),
        createTerminalLeaf("t-b"),
      ]);

      render(
        <PaneTree
          root={root}
          projectId="p1"
          workspaceId="ws-1"
          onTreeChange={applyTo(root, onTreeChange)}
        />,
      );

      await user.click(screen.getByTestId("split-pane-v-t-b"));

      const [nextRoot] = onTreeChange.mock.calls[0]!;
      const region = (nextRoot as SplitContainer).children[1]!;
      expect(region.type).toBe("split");
      expect((region as SplitContainer).direction).toBe("column");
    });
  });

  describe("focus button", () => {
    const twoLeaves = () =>
      split("s-root", "row", [
        createTerminalLeaf("t-a"),
        createTerminalLeaf("t-b"),
      ]);

    it("reports a focus toggle for its own pane", async () => {
      const user = userEvent.setup();
      const onToggleFocusPane = vi.fn();
      render(
        <PaneTree
          root={twoLeaves()}
          projectId="p1"
          workspaceId="ws-1"
          onTreeChange={() => undefined}
          onToggleFocusPane={onToggleFocusPane}
        />,
      );

      await user.click(screen.getByTestId("focus-pane-t-b"));
      expect(onToggleFocusPane).toHaveBeenCalledWith("t-b");
    });

    it("shows pressed state and stays visible while focused", () => {
      render(
        <PaneTree
          root={twoLeaves()}
          projectId="p1"
          workspaceId="ws-1"
          focusedPaneId="t-b"
          onTreeChange={() => undefined}
          onToggleFocusPane={() => undefined}
        />,
      );
      const btn = screen.getByTestId("focus-pane-t-b");
      expect(btn.getAttribute("aria-pressed")).toBe("true");
      expect(btn.className).not.toContain("opacity-0");
    });

    it("is not rendered for a single-leaf workspace", () => {
      render(
        <PaneTree
          root={createTerminalLeaf("t-only")}
          projectId="p1"
          workspaceId="ws-1"
          onTreeChange={() => undefined}
          onToggleFocusPane={() => undefined}
        />,
      );
      expect(screen.queryByTestId("focus-pane-t-only")).toBeNull();
    });
  });
});

describe("the middle button of the mouse", () => {
  const onActivatePane = vi.fn();
  const focus = vi.fn();
  /** What the program in the terminal gets of it. */
  const program = vi.fn();

  function press(system: string, button = 1, isBeside = false) {
    const agent = vi.spyOn(navigator, "userAgent", "get").mockReturnValue(system);
    stubTerminal("t1", focus);
    render(
      <PaneTree
        root={split("s", "row", [
          createTerminalLeaf("t1"),
          createTerminalLeaf("t2"),
        ])}
        projectId="p1"
        workspaceId="ws-1"
        activePaneId="t2"
        onActivatePane={onActivatePane}
        onTreeChange={() => undefined}
      />,
    );
    const xterm = document.createElement("div");
    xterm.className = "xterm";
    xterm.addEventListener("mousedown", program);
    const place = screen.getByTestId("terminal-t1");
    place.append(xterm);
    const isLeftAlone = fireEvent.mouseDown(isBeside ? place : xterm, { button });
    agent.mockRestore();
    return isLeftAlone;
  }

  beforeEach(() => {
    vi.clearAllMocks();
    resetTerminalStoreForTests();
    useTerminalStore.getState().ensureSession("t1", "p1");
    useTerminalStore.getState().markRunning("t1");
  });

  it.each(["Macintosh", "Windows NT"])(
    "pastes into the terminal under it, which gets the keyboard (%s)",
    (system) => {
      expect(press(system)).toBe(false);
      expect(pasteClipboard).toHaveBeenCalledExactlyOnceWith("t1");
      expect(onActivatePane).toHaveBeenCalledWith("t1");
      expect(focus).toHaveBeenCalled();
      expect(program).not.toHaveBeenCalled();
      expect(whoHasKeyboard()).toBe(screen.getByTestId("pane-leaf-t1"));
    },
  );

  it("pastes nothing beside the terminal, as in its title", () => {
    expect(press("Macintosh", 1, true)).toBe(true);
    expect(pasteClipboard).not.toHaveBeenCalled();
  });

  it("is left to Linux, which pastes the selection itself", () => {
    expect(press("X11; Linux x86_64")).toBe(true);
    expect(pasteClipboard).not.toHaveBeenCalled();
    expect(program).toHaveBeenCalledOnce();
  });

  it("pastes nothing where no shell runs", () => {
    useTerminalStore.getState().markExited("t1", 0);
    press("Macintosh");
    expect(pasteClipboard).not.toHaveBeenCalled();
    expect(onActivatePane).toHaveBeenCalledWith("t1");
  });

  it("is the only button that does", () => {
    expect(press("Macintosh", 0)).toBe(true);
    expect(pasteClipboard).not.toHaveBeenCalled();
    expect(program).toHaveBeenCalledOnce();
  });
});
