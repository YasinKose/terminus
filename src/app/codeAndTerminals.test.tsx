import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { toast } from "sonner";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  resetEditorForTests,
  useEditorStore,
} from "@/features/editor/editorStore";
import { useGitStore } from "@/features/git/gitStore";
import { goToTerminal } from "@/features/notifications/goToTerminal";
import { createTerminalLeaf, type PaneNode } from "@/features/panes/model";
import {
  setProjectStoreWorkspaceBridge,
  useProjectStore,
} from "@/features/projects/projectStore";
import { hideSession, moveSession } from "@/features/sessions/sessionActions";
import { useSessionMemory } from "@/features/sessions/sessionMemory";
import { useSettingsStore } from "@/features/settings/settingsStore";
import { resetDefaultTerminalRuntimeRegistryForTests } from "@/features/terminal/runtime";
import { resetTerminalStoreForTests } from "@/features/terminal/terminalStore";
import { useUiStore } from "@/features/ui/uiStore";
import { useWorkspaceStore } from "@/features/workspaces/workspaceStore";
import type { ProjectRecord, WorkspaceRecord } from "@/lib/tauri/contracts";
import type { GitApi } from "@/lib/tauri/git";
import type { WorkspaceApi } from "@/lib/tauri/workspaces";
import {
  resetCloseRequestStoreForTests,
  useCloseRequestStore,
  type CloseRequest,
} from "@/stores/closeRequestStore";
import { stubTypedTerminals, typingIn } from "@/test/typedTerminals";
import { openUnsaved, stubEditorApi, textOf } from "@/test/unsavedFiles";
import { stubWorkspaceWidth } from "@/test/workspaceWidth";
import { AppShell } from "./AppShell";
import { CloseHost } from "./CloseHost";

const pty = vi.hoisted(() => ({ closePty: vi.fn(), openPty: vi.fn() }));
vi.mock("@/lib/tauri/pty", async (original) => {
  const real = await original<typeof import("@/lib/tauri/pty")>();
  return { ...real, tauriPtyApi: { ...real.tauriPtyApi, ...pty } };
});
vi.mock("@/features/claude/resume", async (original) => ({
  ...(await original<object>()),
  freezeSessions: async () => undefined,
}));

const deleteWorkspace = vi.fn<WorkspaceApi["deleteWorkspace"]>();
const saveWorkspace = vi.fn<WorkspaceApi["saveWorkspace"]>();
const setLastActiveWorkspace = vi.fn();
const destroyWindow = vi.fn<() => Promise<void>>();

const project: ProjectRecord = {
  id: "p1",
  canonicalPath: "/p1",
  displayName: "Shop",
  color: "#1DB954",
  lastActiveWorkspaceId: "w1",
  createdAt: 1,
  updatedAt: 1,
};
const workspace = (
  id: string,
  root: PaneNode,
  activePaneId: string,
): WorkspaceRecord => ({
  id,
  projectId: "p1",
  name: id,
  rootJson: JSON.stringify(root),
  activePaneId,
  position: Number(id.slice(1)),
  createdAt: 1,
  updatedAt: 1,
});

const closeTerminal = (id: string): CloseRequest => ({
  kind: "terminal",
  sessionId: id,
  workspaceId: "w1",
  projectId: "p1",
  title: id,
});
const closeWorkspace: CloseRequest = {
  kind: "workspace",
  workspaceId: "w1",
  projectId: "p1",
  name: "w1",
  terminalIds: ["t1", "t2"],
};

// The whole app is drawn for each: slow while the computer is busy.
vi.setConfig({ testTimeout: 30_000 });

const code = () => document.querySelector<HTMLElement>(".cm-content");
const active = () => useWorkspaceStore.getState().activeWorkspaceId;
/** Until everything that waits for nothing else is done. */
const settle = () => act(() => new Promise((done) => setTimeout(done, 30)));

/** One workspace with two terminals, one with the third; a file is open. */
async function show(width = 1400): Promise<void> {
  stubWorkspaceWidth(width);
  const store = useWorkspaceStore.getState();
  store.hydrateFromBootstrap([
    workspace(
      "w1",
      {
        type: "split",
        id: "s1",
        direction: "row",
        children: [createTerminalLeaf("t1"), createTerminalLeaf("t2")],
        sizes: [50, 50],
      },
      "t1",
    ),
    workspace("w2", createTerminalLeaf("t3"), "t3"),
  ]);
  await useProjectStore.getState().selectWorkspace("p1", "w1");
  await openUnsaved("p1", "a.ts");
  render(
    <>
      <AppShell dialogApi={{ openDirectory: async () => null }} />
      <CloseHost destroyWindow={destroyWindow} />
    </>,
  );
  await waitFor(() => expect(code()).not.toBeNull(), { timeout: 10_000 });
  await settle();
  act(() => code()!.focus());
  expect(code()).toHaveFocus();
}

/** As the user does it with the keyboard, from the code. */
async function close(request: CloseRequest): Promise<void> {
  act(() => useCloseRequestStore.getState().requestClose(request));
  await userEvent.click(
    screen.getByTestId(`close-${request.kind}-confirm`),
  );
  await waitFor(() => expect(pty.closePty).toHaveBeenCalled());
  await settle();
}

beforeEach(() => {
  resetEditorForTests();
  resetCloseRequestStoreForTests();
  resetTerminalStoreForTests();
  resetDefaultTerminalRuntimeRegistryForTests();
  stubTypedTerminals();
  useUiStore.setState(useUiStore.getInitialState(), true);
  useSessionMemory.setState({ entries: {} });
  stubEditorApi({
    list: async () => ({ entries: [], isCut: false }),
    write: async () => ({ kind: "saved", version: "v2", stamp: "s2" }),
  });
  useGitStore.setState(useGitStore.getInitialState(), true);
  const locate: GitApi["locate"] = async () => ({
    root: "/p1",
    worktrees: [],
    work: null,
    isOfProject: true,
  });
  const git = { locate, status: () => new Promise(() => {}) };
  useGitStore.getState().setApi(git as Partial<GitApi> as GitApi);
  pty.closePty.mockReset().mockResolvedValue(undefined);
  pty.openPty.mockReset().mockImplementation(async ({ sessionId }) => ({
    sessionId,
    lifecycle: "running",
    cwd: "/p1",
    cols: 80,
    rows: 24,
    foregroundProcessTitle: null,
  }));
  destroyWindow.mockReset().mockResolvedValue(undefined);
  deleteWorkspace.mockReset().mockResolvedValue(undefined);
  saveWorkspace.mockReset().mockImplementation(async (saved) => saved);
  setLastActiveWorkspace.mockReset().mockImplementation(async () => project);
  const api = {
    saveWorkspace,
    saveTwoWorkspaces: async (first, second) => [first, second],
    deleteWorkspace,
    setLastActiveWorkspace,
  } as Partial<WorkspaceApi> as WorkspaceApi;
  useProjectStore.setState({ projects: [project], bootstrapped: true });
  useProjectStore.getState().setApi(api);
  useWorkspaceStore.getState().setApi(api);
  setProjectStoreWorkspaceBridge(useWorkspaceStore.getState());
  vi.spyOn(toast, "error").mockReset().mockReturnValue("");
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  useProjectStore.setState(useProjectStore.getInitialState(), true);
  useWorkspaceStore.setState(useWorkspaceStore.getInitialState(), true);
});

describe("the keyboard stays in the code", () => {
  it("when a terminal is closed and the next one takes its place", async () => {
    await show();
    await close(closeTerminal("t1"));
    expect(typingIn("t1")).toBeNull();
    expect(useWorkspaceStore.getState().getWorkspace("w1")?.activePaneId).toBe(
      "t2",
    );
    expect(code()).toHaveFocus();
  });

  it("when the last terminal is closed and a new one starts by itself", async () => {
    await show();
    await act(() => useProjectStore.getState().selectWorkspace("p1", "w2"));
    act(() => code()!.focus());
    await close({ ...closeTerminal("t3"), workspaceId: "w2" } as CloseRequest);
    await waitFor(() => expect(pty.openPty).toHaveBeenCalledTimes(4));
    await settle();
    expect(code()).toHaveFocus();
  });

  it.each([
    ["beside the terminals", 1400],
    ["over the terminals", 464],
  ])("when a workspace is closed, %s", async (_, width) => {
    await show(width);
    await close(closeWorkspace);
    expect(active()).toBe("w2");
    expect(code()).toHaveFocus();
    // Nobody has chosen the terminal that would be behind it.
    expect(useEditorStore.getState().isOpen).toBe(true);
  });

  it("when the next workspace shows a terminal that was stopped", async () => {
    useSessionMemory.setState({ entries: { t3: { stopped: true } } });
    await show();
    await close(closeWorkspace);
    expect(screen.getByRole("button", { name: "Start terminal" })).toBeVisible();
    expect(code()).toHaveFocus();
  });

  it.each([
    ["hidden", () => hideSession("t1")],
    ["moved to another workspace", () => moveSession("t1", "w2")],
  ])("when a terminal is %s", async (_, change) => {
    await show();
    await act(change);
    await settle();
    expect(useWorkspaceStore.getState().getWorkspace("w1")?.activePaneId).toBe(
      "t2",
    );
    expect(code()).toHaveFocus();
  });

  it("when a workspace is closed without a question", async () => {
    useSettingsStore.setState({ confirmWorkspaceClose: false });
    await show();
    // In WebKit, a click on a button takes the keyboard and gives it to nobody.
    act(() => code()!.blur());
    expect(document.body).toHaveFocus();
    act(() => useCloseRequestStore.getState().requestClose(closeWorkspace));
    await waitFor(() => expect(active()).toBe("w2"));
    await settle();
    useSettingsStore.setState({ confirmWorkspaceClose: true });
    expect(code()).toHaveFocus();
  });

  it("when a workspace could not be closed", async () => {
    await show();
    deleteWorkspace.mockRejectedValue(new Error("stuck"));
    await close(closeWorkspace);
    expect(toast.error).toHaveBeenCalledOnce();
    expect(typingIn("t1")).toBeVisible();
    expect(code()).toHaveFocus();
  });

  it("when Terminus could not quit", async () => {
    await show();
    const [tab] = useEditorStore.getState().tabs;
    act(() =>
      useCloseRequestStore.getState().requestClose({
        kind: "application",
        terminalIds: ["t1", "t2", "t3"],
        projectCount: 1,
        workspaceCount: 2,
      }),
    );
    await userEvent.click(screen.getByRole("button", { name: "Discard" }));
    destroyWindow.mockRejectedValue(new Error("stuck"));
    await userEvent.click(screen.getByTestId("close-application-confirm"));
    await waitFor(() => expect(toast.error).toHaveBeenCalledOnce());
    await settle();
    expect(typingIn("t1")).toBeVisible();
    expect(textOf(tab!.id)).toMatch(/mine$/);
    expect(code()).toHaveFocus();
  });
});

describe("a click into the code counts while a terminal is still being opened", () => {
  it.each([
    ["that runs", "t2", saveWorkspace],
    ["in another workspace, for the first time", "t3", setLastActiveWorkspace],
  ])("%s", async (_, id, call) => {
    await show();
    let goOn = () => {};
    const { getMockImplementation } = call as typeof saveWorkspace;
    const real = getMockImplementation()!;
    (call as typeof saveWorkspace).mockImplementationOnce(async (saved) => {
      await new Promise<void>((done) => {
        goOn = done;
      });
      return real(saved);
    });
    act(() => goToTerminal(id));
    await settle();
    expect(useUiStore.getState().previewed).toBe(id);
    await userEvent.click(code()!);
    expect(code()).toHaveFocus();
    await act(async () => goOn());
    await settle();
    expect(useUiStore.getState().previewed).toBeNull();
    expect(
      useWorkspaceStore.getState().getWorkspace(active()!)?.activePaneId,
    ).toBe(id);
    expect(code()).toHaveFocus();
  });
});

describe("the key that answers a question", () => {
  const press = { key: "Enter", code: "Enter" };
  const space = { key: " ", code: "Space" };
  const escape = { key: "Escape", code: "Escape" };
  const isGone = () => screen.queryByRole("alertdialog") === null;

  it.each([
    ["Save", press],
    ["Discard", press],
    ["Discard", space],
    ["Cancel", press],
    ["Cancel", escape],
  ])("does nothing in the terminal while it is held: %s, %j", async (name, key) => {
    await show();
    const typed = vi.fn();
    act(() => typingIn("t1")!.focus());
    typingIn("t1")!.addEventListener("keydown", typed);
    await userEvent.click(screen.getByRole("button", { name: "Close a.ts" }));
    const answer = await screen.findByRole("button", { name });
    act(() => answer.focus());

    // As a browser does it: a click with Enter at once, with Space at the end.
    fireEvent.keyDown(answer, key);
    if (key === press) fireEvent.click(answer);
    if (key === space) {
      expect(fireEvent.keyDown(answer, { ...key, repeat: true })).toBe(false);
      fireEvent.click(answer);
    }
    await waitFor(() => expect(isGone()).toBe(true));
    await settle();
    expect(typingIn("t1")).toHaveFocus();
    const again = { ...key, repeat: true };
    expect(fireEvent.keyDown(typingIn("t1")!, again)).toBe(false);
    expect(typed).not.toHaveBeenCalled();
    fireEvent.keyUp(typingIn("t1")!, key);
    fireEvent.keyDown(typingIn("t1")!, key);
    fireEvent.keyDown(typingIn("t1")!, again);
    expect(typed).toHaveBeenCalledTimes(2);
  });

  it.each([
    ["Create again", press],
    ["Cancel", escape],
  ])("does nothing after a file was created again: %s", async (name, key) => {
    await show();
    const [tab] = useEditorStore.getState().tabs;
    act(() => useEditorStore.getState().noteOutside(tab!.id, null));
    fireEvent.keyDown(code()!, { key: "s", code: "KeyS", ctrlKey: true });
    const answer = await screen.findByRole("button", { name });
    act(() => answer.focus());
    fireEvent.keyDown(answer, key);
    if (key === press) fireEvent.click(answer);
    await waitFor(() => expect(isGone()).toBe(true));
    // Wherever the user has gone by then.
    act(() => typingIn("t1")!.focus());
    const again = { ...key, repeat: true };
    expect(fireEvent.keyDown(typingIn("t1")!, again)).toBe(false);
    fireEvent.keyUp(typingIn("t1")!, key);
  });
});

describe("a terminal gets the keyboard", () => {
  it("when it was closed in the terminals", async () => {
    await show();
    act(() => typingIn("t1")!.focus());
    await close(closeTerminal("t1"));
    expect(typingIn("t2")).toHaveFocus();
  });

  it.each([
    ["hidden", () => hideSession("t1")],
    ["moved to another workspace", () => moveSession("t1", "w2")],
  ])("when the one that had it is %s", async (_, change) => {
    await show();
    act(() => typingIn("t1")!.focus());
    await act(change);
    await settle();
    expect(typingIn("t2")).toHaveFocus();
  });

  it("when the workspace of the one that had it could not be closed", async () => {
    await show();
    act(() => typingIn("t1")!.focus());
    deleteWorkspace.mockRejectedValue(new Error("stuck"));
    await close(closeWorkspace);
    expect(typingIn("t1")).toHaveFocus();
  });

  it("when the user has chosen it, also right after another was closed", async () => {
    await show();
    await close(closeTerminal("t1"));
    await act(() => goToTerminal("t3"));
    await settle();
    expect(active()).toBe("w2");
    expect(typingIn("t3")).toHaveFocus();
  });

  it("when its workspace was chosen beside the code", async () => {
    await show();
    await act(() => useProjectStore.getState().selectWorkspace("p1", "w2"));
    await settle();
    expect(typingIn("t3")).toHaveFocus();
  });
});
