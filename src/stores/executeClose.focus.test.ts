import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  resetTerminalStoreForTests,
  useTerminalStore,
} from "@/features/terminal/terminalStore";
import type { PtyApi } from "@/lib/tauri/pty";
import type {
  WorkspaceRecord,
  WorkspaceView,
} from "@/lib/tauri/contracts";
import { createTerminalLeaf } from "@/features/panes/model";
import {
  signalAttention,
  useAttentionStore,
} from "@/features/notifications/attention";
import {
  resetEditorForTests,
  unsavedTabs,
  useEditorStore,
} from "@/features/editor/editorStore";
import { openTerminal } from "@/features/notifications/openTerminal";
import { useProjectStore } from "@/features/projects/projectStore";
import {
  addTerminal,
  hideSession,
  moveSession,
} from "@/features/sessions/sessionActions";
import { useSessionMemory } from "@/features/sessions/sessionMemory";
import * as runtime from "@/features/terminal/runtime";
import { useUiStore } from "@/features/ui/uiStore";
import {
  activatePane,
  changeLayout,
  currentPane,
  terminalsIn,
} from "@/features/workspaces/layout";
import { useWorkspaceStore } from "@/features/workspaces/workspaceStore";
import {
  openUnsaved,
  stubEditorApi,
  textOf,
  writeMine,
} from "@/test/unsavedFiles";
import {
  resetCloseRequestStoreForTests,
  useCloseRequestStore,
  type CloseRequest,
} from "./closeRequestStore";
import { executeClose } from "./executeClose";

function view(overrides: Partial<WorkspaceView> = {}): WorkspaceView {
  return {
    id: "ws-1",
    projectId: "p1",
    name: "Workspace 1",
    rootJson: JSON.stringify({
      type: "split",
      id: "s-1",
      direction: "row",
      children: [createTerminalLeaf("t-1"), createTerminalLeaf("t-2")],
      sizes: [50, 50],
    }),
    activePaneId: "t-1",
    position: 0,
    createdAt: 0,
    updatedAt: 0,
    initialized: true,
    ...overrides,
  };
}

const fakePtyApi: PtyApi = {
  openPty: vi.fn(async () => {
    throw new Error("not used");
  }),
  writePty: vi.fn(async () => undefined),
  ackPty: vi.fn(async () => undefined),
  resizePty: vi.fn(async () => undefined),
  closePty: vi.fn(async () => undefined),
  restartPty: vi.fn(async () => {
    throw new Error("not used");
  }),
  listPtyStates: vi.fn(async () => []),
  validateCwd: vi.fn(async (path: string) => path),
};

const fakeRegistry = { delete: vi.fn() };

describe("executeClose focus cleanup", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useUiStore.setState({ focusedPanes: {} });
    useWorkspaceStore.setState({
      workspaces: [view()],
      saveWorkspace: vi.fn(async (w: WorkspaceRecord) => ({
        ...w,
        initialized: true,
      })),
      removeWorkspace: vi.fn(async () => undefined),
    });
  });

  it("clears focus when the focused pane is closed", async () => {
    useUiStore.getState().setFocusedPane("ws-1", "t-1");
    await executeClose(
      {
        kind: "terminal",
        sessionId: "t-1",
        workspaceId: "ws-1",
        projectId: "p1",
        title: "Shell",
      },
      { ptyApi: fakePtyApi, registry: fakeRegistry },
    );
    expect(useUiStore.getState().focusedPanes["ws-1"]).toBeNull();
  });

  it("keeps focus when a different pane is closed", async () => {
    useUiStore.getState().setFocusedPane("ws-1", "t-2");
    await executeClose(
      {
        kind: "terminal",
        sessionId: "t-1",
        workspaceId: "ws-1",
        projectId: "p1",
        title: "Shell",
      },
      { ptyApi: fakePtyApi, registry: fakeRegistry },
    );
    expect(useUiStore.getState().focusedPanes["ws-1"]).toBe("t-2");
  });

  it("drops the workspace entry when the workspace is closed", async () => {
    useUiStore.getState().setFocusedPane("ws-1", "t-1");
    await executeClose(
      {
        kind: "workspace",
        workspaceId: "ws-1",
        projectId: "p1",
        name: "Workspace 1",
        terminalIds: ["t-1", "t-2"],
      },
      { ptyApi: fakePtyApi, registry: fakeRegistry },
    );
    expect(useUiStore.getState().focusedPanes["ws-1"]).toBeUndefined();
  });

  it("lets no terminal start in a workspace that is closing", async () => {
    let finish = () => {};
    vi.mocked(fakePtyApi.closePty).mockImplementationOnce(
      () => new Promise<void>((resolve) => (finish = resolve)),
    );
    const removeWorkspace = vi.fn(async (id: string) =>
      useWorkspaceStore.setState((s) => ({
        workspaces: s.workspaces.filter((w) => w.id !== id),
      })),
    );
    useWorkspaceStore.setState({ removeWorkspace });
    const closing = executeClose(
      {
        kind: "workspace",
        workspaceId: "ws-1",
        projectId: "p1",
        name: "Workspace 1",
        terminalIds: ["t-1", "t-2"],
      },
      { ptyApi: fakePtyApi, registry: fakeRegistry },
    );
    const added = addTerminal("ws-1", { leaf: { initialCwd: "/x" } });
    await vi.waitFor(() => expect(fakePtyApi.closePty).toHaveBeenCalled());
    expect(useUiStore.getState().closingWorkspaces).toEqual(["ws-1"]);
    finish();
    await closing;
    expect(await added).toBeNull();
    expect(useWorkspaceStore.getState().saveWorkspace).not.toHaveBeenCalled();
    expect(useUiStore.getState().closingWorkspaces).toEqual([]);
  });

  it("starts a shell again after the user closes the last terminal", async () => {
    useWorkspaceStore.setState({
      workspaces: [view({ rootJson: JSON.stringify(createTerminalLeaf("t-1")) })],
    });
    useUiStore.getState().keepWorkspaceEmpty("ws-1");
    await executeClose(
      {
        kind: "terminal",
        sessionId: "t-1",
        workspaceId: "ws-1",
        projectId: "p1",
        title: "Shell",
      },
      { ptyApi: fakePtyApi, registry: fakeRegistry },
    );
    expect(useUiStore.getState().keptEmpty).toEqual({});
  });
});

describe("closing what the user agreed to", () => {
  const workspaceRequest = (terminalIds: string[]): CloseRequest => ({
    kind: "workspace",
    workspaceId: "ws-1",
    projectId: "p1",
    name: "Workspace 1",
    terminalIds,
  });
  const terminalRequest: CloseRequest = {
    kind: "terminal",
    sessionId: "t-1",
    workspaceId: "ws-1",
    projectId: "p1",
    title: "Shell",
  };
  const deps = { ptyApi: fakePtyApi, registry: fakeRegistry };
  const status = (id: string) =>
    useTerminalStore.getState().sessions[id]?.status;
  const removeWorkspace = vi.fn(async () => undefined);

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(fakePtyApi.closePty).mockResolvedValue(undefined);
    resetTerminalStoreForTests();
    resetCloseRequestStoreForTests();
    // Once Terminus has ended, nothing would work in its files.
    resetEditorForTests();
    useUiStore.setState({
      focusedPanes: {},
      closingWorkspaces: [],
      quitting: false,
    });
    useWorkspaceStore.setState({
      workspaces: [view({ rootJson: JSON.stringify(createTerminalLeaf("t-1")) })],
      saveWorkspace: vi.fn(async (w: WorkspaceRecord) => ({
        ...w,
        initialized: true,
      })),
      removeWorkspace,
    });
  });

  it("asks again when a terminal was moved there meanwhile", async () => {
    void changeLayout(async () => {
      useWorkspaceStore.setState({ workspaces: [view()] });
    });
    const request = workspaceRequest(["t-1"]);
    useCloseRequestStore.getState().requestClose(request);
    await executeClose(request, deps);
    expect(fakePtyApi.closePty).not.toHaveBeenCalled();
    expect(removeWorkspace).not.toHaveBeenCalled();
    const again = useCloseRequestStore.getState().request!;
    expect(again).toEqual({
      ...workspaceRequest(["t-1", "t-2"]),
      changed: true,
    });

    await executeClose(again, deps);
    expect(fakePtyApi.closePty).toHaveBeenCalledTimes(2);
    expect(removeWorkspace).toHaveBeenCalledOnce();
    expect(useCloseRequestStore.getState().request).toBeNull();
  });

  it("asks again for a project as well", async () => {
    const request: CloseRequest = {
      kind: "project",
      projectId: "p1",
      name: "Shop",
      terminalIds: [],
      workspaceCount: 0,
    };
    await executeClose(request, deps);
    expect(fakePtyApi.closePty).not.toHaveBeenCalled();
    expect(useCloseRequestStore.getState().request).toMatchObject({
      terminalIds: ["t-1"],
      workspaceCount: 1,
    });
  });

  it("works before any terminal was shown", async () => {
    await executeClose(terminalRequest, { ptyApi: fakePtyApi });
    await executeClose(
      {
        kind: "application",
        terminalIds: [],
        projectCount: 1,
        workspaceCount: 1,
      },
      { ptyApi: fakePtyApi },
    );
    expect(useCloseRequestStore.getState().allowExit).toBe(true);
  });

  it("counts as closing until its removal is saved", async () => {
    let save = () => {};
    useWorkspaceStore.setState({
      saveWorkspace: vi.fn(
        (w: WorkspaceRecord) =>
          new Promise<WorkspaceView>((resolve) => {
            save = () => resolve({ ...w, initialized: true });
          }),
      ),
    });
    const closing = executeClose(terminalRequest, deps);
    await vi.waitFor(() =>
      expect(useWorkspaceStore.getState().saveWorkspace).toHaveBeenCalled(),
    );
    expect(status("t-1")).toBe("closing");
    expect(fakeRegistry.delete).not.toHaveBeenCalled();
    save();
    await closing;
    expect(status("t-1")).toBeUndefined();
    expect(fakeRegistry.delete).toHaveBeenCalledWith("t-1");
  });

  it("can be restarted when its removal could not be saved", async () => {
    useWorkspaceStore.setState({
      saveWorkspace: vi.fn(async () => {
        throw new Error("disk full");
      }),
    });
    signalAttention("t-1", "blocked");
    await expect(executeClose(terminalRequest, deps)).rejects.toThrow(
      "disk full",
    );
    expect(status("t-1")).toBe("exited");
    expect(fakeRegistry.delete).not.toHaveBeenCalled();
    expect(useAttentionStore.getState().waiting).toEqual({});
  });

  it("finds a terminal that first came on screen meanwhile", async () => {
    const registry = { delete: vi.fn() };
    const find = vi
      .spyOn(runtime, "getDefaultTerminalRuntimeRegistryIfInitialized")
      .mockReturnValue(null);
    useWorkspaceStore.setState({
      saveWorkspace: vi.fn(async (w: WorkspaceRecord) => {
        find.mockReturnValue(registry as never);
        return { ...w, initialized: true };
      }),
    });
    await executeClose(terminalRequest, { ptyApi: fakePtyApi });
    expect(registry.delete).toHaveBeenCalledWith("t-1");
    find.mockRestore();
  });

  it("asks again when a shell was started before the app quits", async () => {
    const store = useTerminalStore.getState();
    store.ensureSession("t-1", "p1");
    store.markRunning("t-1");
    const destroyWindow = vi.fn(async () => undefined);
    const request: CloseRequest = {
      kind: "application",
      terminalIds: ["t-1"],
      projectCount: 1,
      workspaceCount: 1,
    };
    const quitting = executeClose(request, { ...deps, destroyWindow });
    expect(useUiStore.getState().quitting).toBe(true);
    store.ensureSession("t-2", "p1");
    await quitting;
    expect(fakePtyApi.closePty).not.toHaveBeenCalled();
    expect(useUiStore.getState().quitting).toBe(false);
    const again = useCloseRequestStore.getState().request!;
    expect(again).toEqual({ ...request, terminalIds: ["t-1", "t-2"] });

    await executeClose(again, { ...deps, destroyWindow });
    expect(fakePtyApi.closePty).toHaveBeenCalledTimes(2);
    expect(destroyWindow).toHaveBeenCalledOnce();
  });

  it("can restart what had ended when quitting fails", async () => {
    for (const id of ["t-1", "t-2"]) {
      useTerminalStore.getState().ensureSession(id, "p1");
    }
    vi.mocked(fakePtyApi.closePty)
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error("stuck"));
    await expect(
      executeClose(
        {
          kind: "application",
          terminalIds: ["t-1", "t-2"],
          projectCount: 1,
          workspaceCount: 1,
        },
        deps,
      ),
    ).rejects.toThrow("stuck");
    expect([status("t-1"), status("t-2")]).toEqual(["exited", "error"]);
    expect(fakeRegistry.delete).not.toHaveBeenCalled();
  });

  it("stays without panes when a workspace is done closing meanwhile", async () => {
    let remove = () => {};
    removeWorkspace.mockReturnValueOnce(
      new Promise<undefined>((resolve) => (remove = () => resolve(undefined))),
    );
    const closing = executeClose(workspaceRequest(["t-1"]), deps);
    await vi.waitFor(() => expect(removeWorkspace).toHaveBeenCalled());
    let leave = () => {};
    const quitting = executeClose(
      {
        kind: "application",
        terminalIds: [],
        projectCount: 1,
        workspaceCount: 1,
      },
      {
        ...deps,
        destroyWindow: () => new Promise((resolve) => (leave = resolve)),
      },
    );
    remove();
    await closing;
    expect(useUiStore.getState().quitting).toBe(true);
    await vi.waitFor(() =>
      expect(useCloseRequestStore.getState().allowExit).toBe(true),
    );
    leave();
    await quitting;
  });

  describe("while the programs of a workspace end", () => {
    const save = vi.fn(async (record: WorkspaceRecord) => {
      useWorkspaceStore.getState().upsertWorkspace(record);
      return { ...record, initialized: true };
    });
    const saveTwo = vi.fn(async (a: WorkspaceRecord, b: WorkspaceRecord) => {
      const both = [await save(a), await save(b)] as const;
      return [both[0], both[1]] as [WorkspaceView, WorkspaceView];
    });
    const project: CloseRequest = {
      kind: "project",
      projectId: "p1",
      name: "Shop",
      terminalIds: ["t-1", "t-2"],
      workspaceCount: 1,
    };
    let end = () => {};
    const other = view({
      id: "ws-2",
      projectId: "p2",
      rootJson: JSON.stringify({
        type: "split",
        id: "s-2",
        direction: "row",
        children: [createTerminalLeaf("u-1"), createTerminalLeaf("u-2")],
        sizes: [50, 50],
      }),
      activePaneId: "u-1",
    });
    const get = (id: string) => useWorkspaceStore.getState().getWorkspace(id);

    let closing: Promise<void>;

    /** Returns while the first program is still ending. */
    async function begin(request: CloseRequest): Promise<void> {
      closing = executeClose(request, deps);
      await vi.waitFor(() => expect(fakePtyApi.closePty).toHaveBeenCalled());
    }

    beforeEach(() => {
      vi.mocked(fakePtyApi.closePty).mockImplementationOnce(
        () => new Promise<void>((resolve) => (end = resolve)),
      );
      removeWorkspace.mockImplementation(async () => {
        useWorkspaceStore.setState((state) => ({
          workspaces: state.workspaces.filter(({ id }) => id !== "ws-1"),
        }));
      });
      useWorkspaceStore.setState({
        workspaces: [view(), other],
        activeWorkspaceId: "ws-2",
        saveWorkspace: save,
        saveTwoWorkspaces: saveTwo,
      });
    });

    it("changes other workspaces at once", async () => {
      await begin(workspaceRequest(["t-1", "t-2"]));
      await activatePane("ws-2", "u-2");
      expect(get("ws-2")?.activePaneId).toBe("u-2");
      expect(get("ws-1")).not.toBeNull();
      end();
      await closing;
      expect(get("ws-1")).toBeNull();
      expect(status("t-1")).toBeUndefined();
    });

    it("changes other terminals while one ends", async () => {
      await begin(terminalRequest);
      await activatePane("ws-2", "u-2");
      expect(get("ws-2")?.activePaneId).toBe("u-2");
      await hideSession("t-1");
      end();
      await closing;
      expect(terminalsIn([get("ws-1")!])).toEqual(["t-2"]);
    });

    it("takes nothing in or out of that workspace", async () => {
      await begin(workspaceRequest(["t-1", "t-2"]));
      await moveSession("u-1", "ws-1");
      await moveSession("t-2", "ws-2");
      await openTerminal("t-2");
      expect(await addTerminal("ws-1", { leaf: { initialCwd: "/x" } })).toBeNull();
      expect(save).not.toHaveBeenCalled();
      expect(useWorkspaceStore.getState().activeWorkspaceId).toBe("ws-2");
      end();
      await closing;
      expect(terminalsIn([get("ws-2")!])).toEqual(["u-1", "u-2"]);
    });

    it("asks again when its project got a terminal meanwhile", async () => {
      useProjectStore.setState({ removeProject: vi.fn(async () => undefined) });
      for (const id of ["t-1", "t-2"]) {
        useTerminalStore.getState().ensureSession(id, "p1");
      }
      await begin(project);
      useWorkspaceStore.getState().upsertWorkspace(
        view({
          id: "ws-3",
          rootJson: JSON.stringify(createTerminalLeaf("t-3")),
        }),
      );
      end();
      await closing;
      expect(useProjectStore.getState().removeProject).not.toHaveBeenCalled();
      expect(fakePtyApi.closePty).toHaveBeenCalledTimes(2);
      expect(useCloseRequestStore.getState().request).toMatchObject({
        kind: "project",
        terminalIds: ["t-1", "t-2", "t-3"],
        workspaceCount: 2,
      });
      // What has ended stays that way until the user decides.
      expect([status("t-1"), status("t-2")]).toEqual(["exited", "exited"]);
      expect(fakeRegistry.delete).not.toHaveBeenCalled();
      expect(useUiStore.getState().closingWorkspaces).toEqual([]);
    });

    it("does not take the place of another question", async () => {
      await begin(project);
      useWorkspaceStore.getState().upsertWorkspace(
        view({
          id: "ws-3",
          rootJson: JSON.stringify(createTerminalLeaf("t-3")),
        }),
      );
      const question: CloseRequest = { ...project, projectId: "p2" };
      useCloseRequestStore.getState().requestClose(question);
      end();
      await expect(closing).rejects.toThrow("Something was opened in it");
      expect(useCloseRequestStore.getState().request).toBe(question);
    });

    it("is removed before the app quits", async () => {
      const order: string[] = [];
      removeWorkspace.mockImplementationOnce(async () => {
        order.push("removed");
      });
      await begin(workspaceRequest(["t-1", "t-2"]));
      const quitting = executeClose(
        {
          kind: "application",
          terminalIds: [],
          projectCount: 1,
          workspaceCount: 1,
        },
        {
          ...deps,
          destroyWindow: async () => {
            order.push("quit");
          },
        },
      );
      await new Promise((resolve) => setTimeout(resolve, 20));
      end();
      await Promise.all([closing, quitting]);
      expect(order).toEqual(["removed", "quit"]);
    });

    it("has no pane that a snippet could go to", async () => {
      expect(currentPane("ws-1")).toBe("t-1");
      await begin(workspaceRequest(["t-1", "t-2"]));
      expect(currentPane("ws-1")).toBeNull();
      expect(currentPane("ws-2")).toBe("u-1");
      useUiStore.getState().setQuitting(true);
      expect(currentPane("ws-2")).toBeNull();
      end();
      await closing;
    });

    it("starts nothing again when it cannot be removed", async () => {
      for (const id of ["t-1", "t-2"]) {
        useTerminalStore.getState().ensureSession(id, "p1");
      }
      removeWorkspace.mockRejectedValueOnce(new Error("disk full"));
      await begin(workspaceRequest(["t-1", "t-2"]));
      end();
      await expect(closing).rejects.toThrow("disk full");
      expect([status("t-1"), status("t-2")]).toEqual(["exited", "exited"]);
      expect(fakeRegistry.delete).not.toHaveBeenCalled();
      expect(useUiStore.getState().closingWorkspaces).toEqual([]);
    });

    it("can be closed together with its project", async () => {
      useProjectStore.setState({
        removeProject: vi.fn(async () =>
          useWorkspaceStore.getState().removeProjectWorkspaces("p1"),
        ),
      });
      await begin(workspaceRequest(["t-1", "t-2"]));
      await executeClose(project, deps);
      expect(get("ws-1")).toBeNull();
      end();
      await closing;
      expect(removeWorkspace).not.toHaveBeenCalled();
      expect(useUiStore.getState().closingWorkspaces).toEqual([]);
    });
  });

  describe("with files that are open", () => {
    const project = {
      kind: "project",
      projectId: "p1",
      name: "Shop",
      terminalIds: ["t-1"],
      workspaceCount: 1,
    } as const satisfies CloseRequest;
    const application = {
      kind: "application",
      terminalIds: ["t-1"],
      projectCount: 1,
      workspaceCount: 1,
    } as const satisfies CloseRequest;
    const removeProject = vi.fn(async () => undefined);
    const destroyWindow = vi.fn(async () => undefined);
    const all = { ...deps, destroyWindow };
    const request = () => useCloseRequestStore.getState().request;
    const paths = () => useEditorStore.getState().tabs.map(({ path }) => path);

    beforeEach(() => {
      stubEditorApi();
      removeProject.mockReset().mockResolvedValue(undefined);
      destroyWindow.mockReset().mockResolvedValue(undefined);
      useProjectStore.setState({ removeProject });
      useTerminalStore.getState().ensureSession("t-1", "p1");
    });
    afterEach(resetEditorForTests);

    it("closes those of a project once it is gone, whatever is still read", async () => {
      const discarded = await openUnsaved("p1", "a.ts");
      await openUnsaved("p2", "post.md");
      let read = () => {};
      stubEditorApi({
        read: (_, path) =>
          new Promise((resolve) => {
            read = () =>
              resolve({
                path,
                text: "late",
                version: "v1",
                stamp: "s1",
                lineEnding: "lf",
                hasBom: false,
                byteSize: 4,
                readOnly: null,
              });
          }),
      });
      const opening = useEditorStore
        .getState()
        .openFile({ projectId: "p1", root: "/p1" }, "slow.ts");
      removeProject.mockImplementation(async () => {
        expect(paths()).toEqual(["a.ts", "post.md", "slow.ts"]);
        return undefined;
      });
      await executeClose({ ...project, discarded }, deps);
      expect(removeProject).toHaveBeenCalledOnce();
      expect(paths()).toEqual(["post.md"]);
      read();
      await opening;
      expect(paths()).toEqual(["post.md"]);
      expect(useEditorStore.getState().selected.p1).toBeUndefined();
    });

    it("keeps them when the project cannot be closed", async () => {
      const discarded = await openUnsaved("p1", "a.ts");
      removeProject.mockRejectedValue(new Error("disk full"));
      await expect(
        executeClose({ ...project, discarded }, deps),
      ).rejects.toThrow("disk full");
      expect(textOf(discarded[0]!)).toMatch(/mine$/);
    });

    it.each([project, application])(
      "ends nothing of a $kind while text could be lost that nobody gave up",
      async (next) => {
        const [given] = await openUnsaved("p1", "a.ts", "b.ts");
        const asked = { ...next, discarded: [given!] };
        await executeClose(asked, all);
        expect(fakePtyApi.closePty).not.toHaveBeenCalled();
        expect(removeProject).not.toHaveBeenCalled();
        expect(destroyWindow).not.toHaveBeenCalled();
        expect(useUiStore.getState().quitting).toBe(false);
        // The question comes again. It is a new one, also with the same words.
        expect(request()).toEqual(asked);
        expect(request()).not.toBe(asked);
        expect(paths()).toEqual(["a.ts", "b.ts"]);
      },
    );

    it.each([project, application])(
      "asks again when something is written while the programs of a $kind end",
      async (next) => {
        await useEditorStore
          .getState()
          .openFile({ projectId: "p1", root: "/p1" }, "a.ts");
        const { id } = useEditorStore.getState().tabs[0]!;
        vi.mocked(fakePtyApi.closePty).mockImplementationOnce(async () =>
          writeMine(id),
        );
        await executeClose(next, all);
        expect(fakePtyApi.closePty).toHaveBeenCalledOnce();
        expect(removeProject).not.toHaveBeenCalled();
        expect(destroyWindow).not.toHaveBeenCalled();
        expect(useCloseRequestStore.getState().allowExit).toBe(false);
        expect(unsavedTabs()).toEqual([id]);
        expect(request()?.kind).toBe(next.kind);
        expect(status("t-1")).toBe("exited");
        expect(useUiStore.getState()).toMatchObject({
          quitting: false,
          closingWorkspaces: [],
        });
      },
    );

    it("does not take the place of the question about a tab", async () => {
      const [id] = await openUnsaved("p1", "a.ts");
      useEditorStore.setState({ closingTab: id! });
      await expect(executeClose(project, deps)).rejects.toThrow(
        "Something was opened in it",
      );
      expect(request()).toBeNull();
    });

    it("asks nothing about them for a workspace", async () => {
      const [id] = await openUnsaved("p1", "a.ts");
      await executeClose(workspaceRequest(["t-1"]), deps);
      expect(removeWorkspace).toHaveBeenCalledOnce();
      expect(unsavedTabs()).toEqual([id]);
    });
  });

  it("leaves the question about another terminal open", async () => {
    const store = useCloseRequestStore.getState();
    const first = workspaceRequest(["t-1"]);
    store.requestClose(first);
    const closing = executeClose(first, deps);
    const second: CloseRequest = {
      kind: "terminal",
      sessionId: "t-9",
      title: "Other",
      projectId: "p1",
      workspaceId: "ws-2",
    };
    store.requestClose(second);
    await closing;
    expect(useCloseRequestStore.getState().request).toBe(second);
    store.clear();
  });

  it("goes on as before when the window cannot be closed", async () => {
    useTerminalStore.getState().ensureSession("t-1", "p1");
    const request: CloseRequest = {
      kind: "application",
      terminalIds: ["t-1"],
      projectCount: 1,
      workspaceCount: 1,
    };
    const destroyWindow = async () => {
      throw new Error("no window");
    };
    await expect(
      executeClose(request, { ...deps, destroyWindow }),
    ).rejects.toThrow("no window");
    expect(useCloseRequestStore.getState().allowExit).toBe(false);
    expect(useUiStore.getState().quitting).toBe(false);
    expect(status("t-1")).toBe("exited");
    expect(fakeRegistry.delete).not.toHaveBeenCalled();
    useSessionMemory.getState().remember("t-1", { title: "Kept" });
    expect(useSessionMemory.getState().entries["t-1"]).toBeDefined();
    useSessionMemory.getState().forget("t-1");
  });
});
