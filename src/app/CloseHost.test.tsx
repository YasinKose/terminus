import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { toast } from "sonner";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createTerminalLeaf } from "@/features/panes/model";
import { closeAskedTab, closeChosenTab } from "@/features/editor/editorActions";
import {
  resetEditorForTests,
  unsavedTabs,
  useEditorStore,
} from "@/features/editor/editorStore";
import { useProjectStore } from "@/features/projects/projectStore";
import { useSettingsStore } from "@/features/settings/settingsStore";
import { useWorkspaceStore } from "@/features/workspaces/workspaceStore";
import type { EditorApi, Written } from "@/lib/tauri/editor";
import {
  resetCloseRequestStoreForTests,
  textAtRisk,
  type CloseRequest,
  useCloseRequestStore,
} from "@/stores/closeRequestStore";
import {
  openUnsaved,
  stubEditorApi,
  textOf,
  writeMine,
} from "@/test/unsavedFiles";
import { CloseHost } from "./CloseHost";

const { executeCloseMock, stopTerminalMock, stopWorkspaceMock } = vi.hoisted(
  () => ({
    executeCloseMock: vi.fn(async () => {}),
    stopTerminalMock: vi.fn(async () => {}),
    stopWorkspaceMock: vi.fn(async () => {}),
  }),
);

vi.mock("@/stores/executeClose", () => ({
  executeClose: executeCloseMock,
  stopTerminal: stopTerminalMock,
  stopWorkspace: stopWorkspaceMock,
}));

describe("CloseHost confirmation preferences", () => {
  beforeEach(() => {
    executeCloseMock.mockClear();
    stopTerminalMock.mockClear();
    stopWorkspaceMock.mockClear();
    resetCloseRequestStoreForTests();
    useWorkspaceStore.setState({
      workspaces: [
        {
          id: "workspace-1",
          projectId: "project-1",
          name: "Main",
          rootJson: JSON.stringify(createTerminalLeaf("terminal-1")),
          activePaneId: "terminal-1",
          position: 0,
          createdAt: 0,
          updatedAt: 0,
          initialized: true,
        },
      ],
    });
    useSettingsStore.setState({
      confirmTerminalClose: true,
      confirmWorkspaceClose: true,
    });
  });

  it("closes a terminal without rendering a dialog when its confirmation is disabled", async () => {
    const request: CloseRequest = {
      kind: "terminal",
      sessionId: "terminal-1",
      workspaceId: "workspace-1",
      projectId: "project-1",
      title: "Local shell",
    };
    useSettingsStore.setState({ confirmTerminalClose: false });
    useCloseRequestStore.getState().requestClose(request);

    render(<CloseHost />);

    expect(
      screen.queryByTestId("close-terminal-dialog"),
    ).not.toBeInTheDocument();
    await waitFor(() => {
      expect(executeCloseMock).toHaveBeenCalledWith(request, {
        destroyWindow: undefined,
      });
    });
    expect(executeCloseMock).toHaveBeenCalledTimes(1);
  });

  it("closes a workspace without rendering a dialog when its confirmation is disabled", async () => {
    const request: CloseRequest = {
      kind: "workspace",
      workspaceId: "workspace-1",
      projectId: "project-1",
      name: "Backend",
      terminalIds: ["t1", "t2"],
    };
    useSettingsStore.setState({ confirmWorkspaceClose: false });
    useCloseRequestStore.getState().requestClose(request);

    render(<CloseHost />);

    expect(
      screen.queryByTestId("close-workspace-dialog"),
    ).not.toBeInTheDocument();
    await waitFor(() => {
      expect(executeCloseMock).toHaveBeenCalledWith(request, {
        destroyWindow: undefined,
      });
    });
    expect(executeCloseMock).toHaveBeenCalledTimes(1);
  });

  it("lets the key that closes for good do nothing else", async () => {
    useCloseRequestStore.getState().requestClose({
      kind: "workspace",
      workspaceId: "workspace-1",
      projectId: "project-1",
      name: "Main",
      terminalIds: ["terminal-1"],
    });
    render(<CloseHost />);
    await userEvent.click(screen.getByTestId("close-workspace-confirm"));
    expect(executeCloseMock).toHaveBeenCalledOnce();
    const held = { key: "Enter", code: "Enter", repeat: true };
    expect(fireEvent.keyDown(document.body, held)).toBe(false);
    fireEvent.keyUp(document.body, held);
  });

  it("asks about a workspace that changed, whatever the setting", () => {
    useSettingsStore.setState({ confirmWorkspaceClose: false });
    useCloseRequestStore.getState().requestClose({
      kind: "workspace",
      workspaceId: "workspace-1",
      projectId: "project-1",
      name: "Main",
      terminalIds: ["t1", "t2"],
      changed: true,
    });
    render(<CloseHost />);
    expect(screen.getByTestId("close-workspace-dialog")).toBeVisible();
    expect(executeCloseMock).not.toHaveBeenCalled();
  });

  it("says when quitting ends nothing", () => {
    const request = {
      kind: "application",
      terminalIds: ["t1", "t2"],
      projectCount: 1,
      workspaceCount: 1,
    } as const satisfies CloseRequest;
    useCloseRequestStore.getState().requestClose({ ...request, terminalIds: [] });
    const { rerender } = render(<CloseHost />);
    expect(screen.getByText(/No terminal is running/)).toBeVisible();
    act(() =>
      useCloseRequestStore
        .getState()
        .requestClose({ ...request, terminalIds: ["t1", "t2"] }),
    );
    rerender(<CloseHost />);
    expect(screen.getByText(/2 terminals/)).toBeVisible();
  });

  it("stops a terminal instead of closing it", async () => {
    const request: CloseRequest = {
      kind: "terminal",
      sessionId: "terminal-1",
      workspaceId: "workspace-1",
      projectId: "project-1",
      title: "Local shell",
      // Chosen in a menu: a question even when X asks none.
      stops: true,
    };
    useSettingsStore.setState({ confirmTerminalClose: false });
    useCloseRequestStore.getState().requestClose(request);
    render(<CloseHost />);
    expect(executeCloseMock).not.toHaveBeenCalled();
    await userEvent.click(screen.getByTestId("stop-terminal-confirm"));
    expect(stopTerminalMock).toHaveBeenCalledExactlyOnceWith("terminal-1");
    expect(executeCloseMock).not.toHaveBeenCalled();
    expect(useCloseRequestStore.getState().request).toBeNull();
  });

  it("asks before it stops a workspace, also when closing does not ask", async () => {
    useSettingsStore.setState({ confirmWorkspaceClose: false });
    useCloseRequestStore.getState().requestClose({
      kind: "workspace",
      workspaceId: "workspace-1",
      projectId: "project-1",
      name: "Main",
      terminalIds: ["terminal-1"],
      stops: true,
    });
    render(<CloseHost />);
    expect(stopWorkspaceMock).not.toHaveBeenCalled();
    const button = screen.getByTestId("stop-workspace-confirm");
    await userEvent.click(button);
    // It is still down, and the keyboard is in a terminal that goes on.
    const held = { key: "Enter", code: "Enter", repeat: true };
    expect(fireEvent.keyDown(document.body, held)).toBe(false);
    fireEvent.keyUp(document.body, held);
    expect(stopWorkspaceMock).toHaveBeenCalledExactlyOnceWith("workspace-1", [
      "terminal-1",
    ]);
    expect(executeCloseMock).not.toHaveBeenCalled();
    expect(useCloseRequestStore.getState().request).toBeNull();
  });
});

describe("CloseHost with text that is not saved", () => {
  const write = vi.fn<EditorApi["write"]>();
  const application = {
    kind: "application",
    terminalIds: ["t1"],
    projectCount: 2,
    workspaceCount: 2,
  } as const satisfies CloseRequest;
  const project = {
    kind: "project",
    projectId: "shop",
    name: "Shop",
    terminalIds: ["t1"],
    workspaceCount: 1,
  } as const satisfies CloseRequest;

  const editor = () => useEditorStore.getState();
  const request = () => useCloseRequestStore.getState().request;
  const ask = (next: CloseRequest) =>
    act(() => useCloseRequestStore.getState().requestClose(next));
  const question = () => screen.queryByTestId("unsaved-dialog");
  const names = () =>
    screen.getAllByRole("listitem").map((item) => item.textContent);
  const press = (name: string) =>
    userEvent.click(screen.getByRole("button", { name }));

  beforeEach(() => {
    executeCloseMock.mockClear();
    resetCloseRequestStoreForTests();
    resetEditorForTests();
    write
      .mockReset()
      .mockResolvedValue({ kind: "saved", version: "v2", stamp: "s2" });
    stubEditorApi({ write });
    useProjectStore.setState({ activeProjectId: "shop" });
    useSettingsStore.setState({
      confirmTerminalClose: true,
      confirmWorkspaceClose: true,
    });
    vi.spyOn(toast, "error").mockReset().mockReturnValue("");
  });
  afterEach(() => useProjectStore.setState({ activeProjectId: null }));

  it.each([
    ["Terminus", application, "close-application", ["a.ts", "b.ts", "post.md"]],
    ["a project", project, "close-project", ["a.ts", "b.ts"]],
  ] as const)(
    "names all files in one question before it closes %s",
    async (_, next, dialog, files) => {
      const ids = [
        ...(await openUnsaved("shop", "a.ts", "b.ts")),
        ...(await openUnsaved("blog", "post.md")),
      ];
      render(<CloseHost />);
      ask(next);
      expect(names()).toEqual(files);
      expect(screen.queryByTestId(`${dialog}-dialog`)).toBeNull();

      await press("Discard");
      expect(question()).toBeNull();
      expect(screen.getByTestId(`${dialog}-dialog`)).toBeVisible();
      expect(executeCloseMock).not.toHaveBeenCalled();
      expect(screen.getByRole("button", { name: "Cancel" })).toHaveFocus();
      // Nothing is gone before the thing itself is closed.
      await press("Cancel");
      expect(request()).toBeNull();
      expect(executeCloseMock).not.toHaveBeenCalled();
      for (const id of ids) expect(textOf(id)).toMatch(/mine$/);
      expect(unsavedTabs()).toEqual(ids);

      // Next time it is a new question.
      ask(next);
      expect(names()).toHaveLength(files.length);
      await press("Discard");
      await userEvent.click(screen.getByTestId(`${dialog}-confirm`));
      expect(executeCloseMock).toHaveBeenCalledExactlyOnceWith(
        { ...next, discarded: ids.slice(0, files.length) },
        { destroyWindow: undefined },
      );
    },
  );

  it("goes on after everything was saved", async () => {
    await openUnsaved("shop", "a.ts");
    render(<CloseHost />);
    ask(application);
    await press("Save");
    expect(await screen.findByTestId("close-application-dialog")).toBeVisible();
    expect(question()).toBeNull();
    expect(unsavedTabs()).toEqual([]);
  });

  it("gives up only what the user has discarded", async () => {
    const [id] = await openUnsaved("shop", "a.ts");
    render(<CloseHost />);
    ask(application);
    await press("Save");
    const confirm = await screen.findByTestId("close-application-confirm");
    act(() => writeMine(id!));
    await userEvent.click(confirm);
    // This is what `executeClose` asks about once more.
    const [closed] = executeCloseMock.mock.lastCall as unknown as [CloseRequest];
    expect(textAtRisk(closed)).toEqual([id]);
  });

  it.each([application, project])(
    "keeps everything open when a save of $kind fails",
    async (next) => {
      const ids = await openUnsaved("shop", "a.ts", "b.ts");
      write.mockRejectedValue(new Error("disk full"));
      render(<CloseHost />);
      ask(next);
      await press("Save");
      await waitFor(() => expect(request()).toBeNull());
      expect(screen.queryByRole("alertdialog")).toBeNull();
      expect(executeCloseMock).not.toHaveBeenCalled();
      expect(unsavedTabs()).toEqual(ids);
      expect(editor().selected.shop).toBe(ids[0]);
      expect(toast.error).toHaveBeenCalledOnce();
    },
  );

  it("asks only what it asks today without such text", async () => {
    await openUnsaved("blog", "post.md");
    render(<CloseHost />);
    ask(project);
    expect(question()).toBeNull();
    expect(screen.getByTestId("close-project-dialog")).toBeVisible();
  });

  it("asks nothing about files for a workspace", async () => {
    await openUnsaved("shop", "a.ts");
    render(<CloseHost />);
    ask({
      kind: "workspace",
      workspaceId: "workspace-1",
      projectId: "shop",
      name: "Main",
      terminalIds: [],
    });
    expect(question()).toBeNull();
    expect(screen.getByTestId("close-workspace-dialog")).toBeVisible();
  });

  it("does not take a save for one question as the answer to the next", async () => {
    await openUnsaved("shop", "a.ts");
    await openUnsaved("blog", "post.md");
    let end = (_: Written) => {};
    write.mockReturnValueOnce(new Promise((resolve) => (end = resolve)));
    render(<CloseHost />);
    ask(project);
    await press("Save");
    // Command + Q, while the project is asked about.
    ask(application);
    expect(names()).toHaveLength(2);
    expect(screen.getByRole("button", { name: "Discard" })).toBeEnabled();
    await act(async () => end({ kind: "deleted" }));
    expect(request()).toBe(application);
    expect(question()).toBeVisible();
  });

  describe("in one tab", () => {
    it("closes it after Save", async () => {
      await openUnsaved("shop", "a.ts");
      render(<CloseHost />);
      act(closeChosenTab);
      expect(names()).toEqual(["a.ts"]);
      expect(editor().tabs).toHaveLength(1);
      await press("Save");
      await waitFor(() => expect(editor().tabs).toEqual([]));
      expect(write).toHaveBeenCalledOnce();
      expect(question()).toBeNull();
    });

    it("closes it after Discard, and writes nothing", async () => {
      const [a, b] = await openUnsaved("shop", "a.ts", "b.ts");
      render(<CloseHost />);
      act(closeChosenTab);
      await press("Discard");
      expect(editor().tabs.map(({ id }) => id)).toEqual([a]);
      expect(textOf(b!)).toBeUndefined();
      expect(write).not.toHaveBeenCalled();
      expect(question()).toBeNull();
    });

    it.each([
      ["Cancel", () => press("Cancel")],
      ["Escape", () => userEvent.keyboard("{Escape}")],
    ])("changes nothing with %s", async (_, answer) => {
      const [id] = await openUnsaved("shop", "a.ts");
      render(<CloseHost />);
      act(closeChosenTab);
      await answer();
      expect(question()).toBeNull();
      expect(textOf(id!)).toMatch(/mine$/);
      expect(unsavedTabs()).toEqual([id]);
      act(closeChosenTab);
      expect(question()).toBeVisible();
    });

    it("stays when the save fails", async () => {
      const [id] = await openUnsaved("shop", "a.ts");
      write.mockRejectedValue(new Error("disk full"));
      render(<CloseHost />);
      act(closeChosenTab);
      await press("Save");
      await waitFor(() => expect(question()).toBeNull());
      expect(unsavedTabs()).toEqual([id]);
      expect(toast.error).toHaveBeenCalledOnce();
    });

    it("is asked on when the text was changed after it was saved", async () => {
      const [id] = await openUnsaved("shop", "a.ts");
      render(<CloseHost />);
      act(closeChosenTab);
      // What the dialog says after Save.
      act(() => closeAskedTab([]));
      expect(question()).toBeVisible();
      expect(textOf(id!)).toMatch(/mine$/);
    });

    it("is one question at a time", async () => {
      const [id] = await openUnsaved("shop", "a.ts");
      render(<CloseHost />);
      ask(application);
      act(closeChosenTab);
      expect(editor().closingTab).toBeNull();
      act(() => useCloseRequestStore.getState().cancel());

      act(closeChosenTab);
      ask(application);
      expect(request()).toBeNull();
      expect(screen.getAllByRole("alertdialog")).toHaveLength(1);
      expect(editor().closingTab).toBe(id);
      // Gone with its tab, so that nothing waits for an answer for ever.
      act(() => editor().dropProject("shop"));
      expect(question()).toBeNull();
      ask(application);
      expect(request()).toBe(application);
    });

    it("comes also after a terminal could not be closed without a question", async () => {
      await openUnsaved("shop", "a.ts");
      useSettingsStore.setState({ confirmTerminalClose: false });
      executeCloseMock.mockRejectedValueOnce(new Error("stuck"));
      render(<CloseHost />);
      ask({
        kind: "terminal",
        sessionId: "terminal-1",
        workspaceId: "workspace-1",
        projectId: "shop",
        title: "Local shell",
      });
      await waitFor(() => expect(toast.error).toHaveBeenCalledOnce());
      expect(executeCloseMock).toHaveBeenCalledOnce();
      act(closeChosenTab);
      expect(question()).toBeVisible();
    });
  });
});
