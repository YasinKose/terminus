import { beforeEach, describe, expect, it } from "vitest";
import {
  resetEditorForTests,
  useEditorStore,
} from "@/features/editor/editorStore";
import { revealTerminals, terminalCover, useUiStore } from "./uiStore";

describe("uiStore focusedPanes", () => {
  beforeEach(() => {
    useUiStore.setState({ focusedPanes: {} });
  });

  it("toggleFocusedPane focuses a pane and toggles it back off", () => {
    useUiStore.getState().toggleFocusedPane("ws-1", "pane-a");
    expect(useUiStore.getState().focusedPanes["ws-1"]).toBe("pane-a");

    useUiStore.getState().toggleFocusedPane("ws-1", "pane-a");
    expect(useUiStore.getState().focusedPanes["ws-1"]).toBeNull();
  });

  it("toggleFocusedPane on another pane moves focus to it", () => {
    useUiStore.getState().toggleFocusedPane("ws-1", "pane-a");
    useUiStore.getState().toggleFocusedPane("ws-1", "pane-b");
    expect(useUiStore.getState().focusedPanes["ws-1"]).toBe("pane-b");
  });

  it("keeps focus state independent per workspace", () => {
    useUiStore.getState().toggleFocusedPane("ws-1", "pane-a");
    useUiStore.getState().toggleFocusedPane("ws-2", "pane-b");
    useUiStore.getState().toggleFocusedPane("ws-2", "pane-b");
    expect(useUiStore.getState().focusedPanes["ws-1"]).toBe("pane-a");
    expect(useUiStore.getState().focusedPanes["ws-2"]).toBeNull();
  });

  it("setFocusedPane(null) clears focus", () => {
    useUiStore.getState().setFocusedPane("ws-1", "pane-a");
    useUiStore.getState().setFocusedPane("ws-1", null);
    expect(useUiStore.getState().focusedPanes["ws-1"]).toBeNull();
  });

  it("clearFocusedPanes removes entries only for the given workspaces", () => {
    useUiStore.getState().setFocusedPane("ws-1", "pane-a");
    useUiStore.getState().setFocusedPane("ws-2", "pane-b");
    useUiStore.getState().clearFocusedPanes(["ws-1"]);
    expect(useUiStore.getState().focusedPanes["ws-1"]).toBeUndefined();
    expect(useUiStore.getState().focusedPanes["ws-2"]).toBe("pane-b");
  });
});

describe("side panels and the editor", () => {
  const openedLast = () => useEditorStore.getState().openedLast;

  beforeEach(() => {
    resetEditorForTests();
    useUiStore.setState({ sidePanel: null, gitPanelOpen: false });
  });

  it("notes that a panel was opened last, however it was opened", () => {
    const ui = useUiStore.getState();
    for (const open of [
      () => ui.setSidePanel("git"),
      () => ui.toggleSidePanel("tasks"),
      () => ui.setGitPanelOpen(true),
      () => ui.toggleSnippetsPanel(),
    ]) {
      useEditorStore.getState().setOpen(true);
      expect(openedLast()).toBe("editor");
      open();
      expect(openedLast()).toBe("panel");
    }
  });

  it("does not take closing one for opening it", () => {
    const ui = useUiStore.getState();
    ui.setSidePanel("git");
    useEditorStore.getState().setOpen(true);
    ui.setSidePanel(null);
    ui.setGitPanelOpen(false);
    expect(openedLast()).toBe("editor");
    ui.toggleGitPanel();
    useEditorStore.getState().setOpen(true);
    ui.toggleGitPanel();
    expect(useUiStore.getState()).toMatchObject({
      sidePanel: null,
      gitPanelOpen: false,
    });
    expect(openedLast()).toBe("editor");
  });
});

describe("Jira over the terminals", () => {
  const ui = () => useUiStore.getState();
  const editor = () => useEditorStore.getState();

  beforeEach(() => {
    resetEditorForTests();
    useUiStore.setState({
      jira: null,
      previewed: null,
      sidePanel: null,
      gitPanelOpen: false,
    });
  });

  it("says what is over them", () => {
    expect(terminalCover()).toBeNull();
    useEditorStore.setState({ isOpen: true, covers: false });
    expect(terminalCover()).toBeNull();
    useEditorStore.setState({ covers: true });
    expect(terminalCover()).toBe("editor");
    ui().openJira();
    expect(terminalCover()).toBe("jira");
    ui().setPreviewed("t1");
    expect(terminalCover()).toBeNull();
    ui().setPreviewed(null);
    expect(terminalCover()).toBe("jira");
    ui().closeJira();
    expect(terminalCover()).toBe("editor");
  });

  it("opens the same issue again when it is asked for again", () => {
    const target = { site: "example.atlassian.net", key: "ABC-1" };
    ui().openJira(target);
    const first = ui().jira;
    expect(first).toEqual({ target });
    ui().openJira(target);
    expect(ui().jira).toEqual({ target });
    expect(ui().jira).not.toBe(first);
    ui().toggleJira();
    expect(ui().jira).toBeNull();
    ui().toggleJira();
    expect(ui().jira).toEqual({});
  });

  it.each([null, "t1"])(
    "goes for the terminals, with an editor over them (looked at: %s)",
    (previewed) => {
      useEditorStore.setState({ isOpen: true, covers: true });
      ui().openJira();
      ui().setPreviewed(previewed);
      revealTerminals();
      expect(ui().jira).toBeNull();
      expect(editor().isOpen).toBe(false);
    },
  );

  it("leaves an editor beside them open", () => {
    useEditorStore.setState({ isOpen: true, covers: false });
    ui().openJira();
    revealTerminals();
    expect(ui().jira).toBeNull();
    expect(editor().isOpen).toBe(true);
  });

  it.each([
    ["toggled", () => ui().toggleSidePanel("tasks")],
    ["toggled by its own command", () => ui().toggleTasksPanel()],
    ["opened", () => ui().setSidePanel("tasks")],
  ])("goes for a panel that is %s, open before or not", (_, open) => {
    for (const before of [null, "git", "tasks"] as const) {
      ui().setSidePanel(before);
      ui().openJira();
      open();
      expect(ui()).toMatchObject({ jira: null, sidePanel: "tasks" });
    }
  });

  it("goes for the git panel, too", () => {
    for (const open of [
      () => ui().toggleGitPanel(),
      () => ui().setGitPanelOpen(true),
    ]) {
      ui().openJira();
      open();
      expect(ui()).toMatchObject({ jira: null, gitPanelOpen: true });
    }
  });

  it("stays when a panel closes for lack of room", () => {
    ui().setSidePanel("git");
    ui().openJira();
    ui().setSidePanel(null);
    expect(ui().sidePanel).toBeNull();
    expect(terminalCover()).toBe("jira");
  });
});
