import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { toast } from "sonner";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/components/ui/tooltip";
import { EditorArea } from "@/features/editor/EditorArea";
import { closeChosenTab } from "@/features/editor/editorActions";
import {
  resetEditorForTests,
  unsavedTabs,
  useEditorStore,
} from "@/features/editor/editorStore";
import { isEditorMeant } from "@/features/editor/focusCode";
import { saveTab } from "@/features/editor/saveTab";
import { createTerminalLeaf } from "@/features/panes/model";
import { useGitStore } from "@/features/git/gitStore";
import { useProjectStore } from "@/features/projects/projectStore";
import {
  resetTerminalStoreForTests,
  useTerminalStore,
} from "@/features/terminal/terminalStore";
import { useKeyboardHome } from "@/features/terminal/useKeyboardHome";
import { useUiStore } from "@/features/ui/uiStore";
import { useWorkspaceStore } from "@/features/workspaces/workspaceStore";
import type { ProjectRecord, WorkspaceView } from "@/lib/tauri/contracts";
import type { EditorApi } from "@/lib/tauri/editor";
import type { GitApi } from "@/lib/tauri/git";
import {
  resetCloseRequestStoreForTests,
  useCloseRequestStore,
  type CloseRequest,
} from "@/stores/closeRequestStore";
import { fakeDisk } from "@/test/fakeDisk";
import {
  openUnsaved,
  stubEditorApi,
  textOf,
  writeMine,
} from "@/test/unsavedFiles";
import { stubWorkspaceWidth } from "@/test/workspaceWidth";
import { CloseHost } from "./CloseHost";

const pty = vi.hoisted(() => ({ closePty: vi.fn() }));
vi.mock("@/lib/tauri/pty", async (original) => {
  const real = await original<typeof import("@/lib/tauri/pty")>();
  const tauriPtyApi = { ...real.tauriPtyApi, closePty: pty.closePty };
  return { ...real, tauriPtyApi };
});
vi.mock("@/features/claude/resume", async (original) => ({
  ...(await original<object>()),
  freezeSessions: async () => undefined,
}));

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
const both = [project, application];

const write = vi.fn<EditorApi["write"]>();
const removeProject = vi.fn<(projectId: string) => Promise<void>>();
const destroyWindow = vi.fn<() => Promise<void>>();
/** What really closes a project, or Terminus. */
const closes = { project: removeProject, application: destroyWindow };

const editor = () => useEditorStore.getState();
const request = () => useCloseRequestStore.getState().request;
const area = () => screen.getByRole("region", { name: "Editor" });
const code = () => document.querySelector(".cm-content");
const question = () => screen.queryByTestId("unsaved-dialog");
const dialog = (kind: string) => screen.queryByTestId(`close-${kind}-dialog`);
const names = () =>
  screen.getAllByRole("listitem").map((item) => item.textContent);
const ask = (next: CloseRequest) =>
  act(() => useCloseRequestStore.getState().requestClose(next));
const press = (name: string) =>
  userEvent.click(screen.getByRole("button", { name }));
const confirm = (kind: string) =>
  userEvent.click(screen.getByTestId(`close-${kind}-confirm`));
/** Until everything that waits for nothing else is done. */
const settle = () => act(() => new Promise((done) => setTimeout(done, 20)));

/** What still goes on when a test has failed would hold up the next one. */
let ends: ((error?: Error) => Promise<void>)[] = [];

/** The next call goes on until it is told how it ends. */
function hold(call: {
  mockImplementationOnce: (run: () => Promise<void>) => unknown;
}) {
  let end = (_?: Error) => {};
  call.mockImplementationOnce(
    () =>
      new Promise((resolve, reject) => {
        end = (error) => (error ? reject(error) : resolve());
      }),
  );
  ends.push(async (error) => {
    end(error);
    await settle();
  });
  return ends.at(-1)!;
}

function Shell() {
  useKeyboardHome();
  return (
    <TooltipProvider>
      <button type="button">elsewhere</button>
      <main id="workspace-main">
        <EditorArea projectId="p1" sessionId={null} />
      </main>
      <CloseHost destroyWindow={destroyWindow} />
    </TooltipProvider>
  );
}

/** With one unsaved file in the area, and the keyboard in it. */
async function show(): Promise<string> {
  const [id] = await openUnsaved("p1", "a.ts");
  render(<Shell />);
  act(() => (code() as HTMLElement).focus());
  return id!;
}

/** Up to the moment in which the programs end. */
async function discard(next: CloseRequest) {
  ask(next);
  await press("Discard");
  await confirm(next.kind);
  await waitFor(() => expect(pty.closePty).toHaveBeenCalled());
  await settle();
  expect(screen.queryByRole("alertdialog")).toBeNull();
}

beforeEach(() => {
  resetEditorForTests();
  resetCloseRequestStoreForTests();
  resetTerminalStoreForTests();
  useUiStore.setState({ quitting: false, closingWorkspaces: [] });
  write
    .mockReset()
    .mockResolvedValue({ kind: "saved", version: "v2", stamp: "s2" });
  stubEditorApi({ write });
  for (const call of [pty.closePty, removeProject, destroyWindow]) {
    call.mockReset().mockResolvedValue(undefined);
  }
  useProjectStore.setState({ activeProjectId: "p1", removeProject });
  const workspace: WorkspaceView = {
    id: "w-1",
    projectId: "p1",
    name: "Main",
    rootJson: JSON.stringify(createTerminalLeaf("t-1")),
    activePaneId: "t-1",
    position: 0,
    createdAt: 0,
    updatedAt: 0,
    initialized: true,
  };
  useWorkspaceStore.setState({ workspaces: [workspace] });
  useTerminalStore.getState().ensureSession("t-1", "p1");
  vi.spyOn(toast, "error").mockReset().mockReturnValue("");
});
afterEach(async () => {
  for (const end of ends) await end();
  ends = [];
  useProjectStore.setState(useProjectStore.getInitialState(), true);
  useWorkspaceStore.setState(useWorkspaceStore.getInitialState(), true);
});

describe.each(both)("files while a $kind closes", (next) => {
  it("ask nothing that could no longer be answered", async () => {
    const id = await show();
    const end = hold(pty.closePty);
    await discard(next);
    expect(area()).toHaveAttribute("inert");
    // The file is meant, and no terminal: but it closes already.
    expect(isEditorMeant()).toBe(true);
    act(closeChosenTab);
    expect(editor().closingTab).toBeNull();
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(textOf(id)).toMatch(/mine$/);

    await end();
    expect(closes[next.kind]).toHaveBeenCalledOnce();
    expect(request()).toBeNull();
  });

  it("are not saved, so that nothing says that the text is kept", async () => {
    const id = await show();
    const end = hold(pty.closePty);
    await discard(next);
    write.mockRejectedValue(new Error("disk full"));
    await act(async () => expect(await saveTab(id)).toBe(false));
    expect(write).not.toHaveBeenCalled();
    expect(toast.error).not.toHaveBeenCalled();
    await end();
    expect(closes[next.kind]).toHaveBeenCalledOnce();
  });

  it("are not saved either once an older save has ended", async () => {
    const id = await show();
    const endWrite = hold(write as never);
    act(() => void saveTab(id));
    act(() => writeMine(id));
    act(() => void saveTab(id));
    const end = hold(pty.closePty);
    await discard(next);
    await endWrite(new Error("disk full"));
    expect(write).toHaveBeenCalledOnce();
    expect(toast.error).not.toHaveBeenCalled();
    await end();
    expect(closes[next.kind]).toHaveBeenCalledOnce();
  });

  it("ask no second time about what closes already", async () => {
    await show();
    const end = hold(pty.closePty);
    await discard(next);
    ask(project);
    expect(request()).toBeNull();
    await end();
    expect(closes[next.kind]).toHaveBeenCalledOnce();
  });

  it.each([
    ["the programs do not end", pty.closePty],
    ["it cannot be closed", closes[next.kind]],
  ])("work again when %s", async (_, call) => {
    const id = await show();
    const end = hold(call);
    await discard(next);
    expect(area()).toHaveAttribute("inert");
    expect(area()).not.toContainElement(document.activeElement as HTMLElement);

    await end(new Error("stuck"));
    expect(toast.error).toHaveBeenCalledOnce();
    expect(area()).not.toHaveAttribute("inert");
    expect(code()).toHaveFocus();
    act(() => writeMine(id));
    expect(textOf(id)).toMatch(/minemine$/);
    await act(async () => expect(await saveTab(id)).toBe(true));
    expect(write).toHaveBeenCalledOnce();
    act(() => writeMine(id));
    act(closeChosenTab);
    expect(question()).toBeVisible();
    await press("Discard");
    expect(editor().tabs).toEqual([]);
  });

  it("leave the tree alone, and give it the keyboard again", async () => {
    const { list, status } = fakeDisk({ "/p1": ["a.ts", "b.ts"] });
    const locate = vi.fn<GitApi["locate"]>(async () => ({
      root: "/p1",
      worktrees: [],
      work: null,
      isOfProject: true,
    }));
    const git = { status, locate };
    useGitStore.getState().setApi(git as Partial<GitApi> as GitApi);
    const place = { id: "p1", canonicalPath: "/p1", displayName: "Shop" };
    useProjectStore.setState({ projects: [place as ProjectRecord] });
    stubWorkspaceWidth(1000);
    try {
      await show();
      const row = await screen.findByRole("treeitem", { name: "b.ts" });
      act(() => row.focus());
      const end = hold(pty.closePty);
      await discard(next);
      const looks = [list, status, locate];
      for (const look of looks) look.mockClear();
      act(() => void window.dispatchEvent(new Event("focus")));
      await settle();
      for (const look of looks) expect(look).not.toHaveBeenCalled();

      await end(new Error("stuck"));
      expect(row).toHaveFocus();
      expect(list).toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
      vi.restoreAllMocks();
    }
  });

  it("leave the keyboard to who has got it meanwhile", async () => {
    await show();
    const end = hold(pty.closePty);
    await discard(next);
    const elsewhere = screen.getByRole("button", { name: "elsewhere" });
    act(() => elsewhere.focus());
    await end(new Error("stuck"));
    expect(elsewhere).toHaveFocus();
  });

  it("get the keyboard back after it was asked again", async () => {
    const id = await show();
    const end = hold(pty.closePty);
    await discard(next);
    // By something that was on its way already.
    await act(async () => {
      await openUnsaved("p1", "b.ts");
      editor().selectTab(id);
    });
    // Before the question takes it, which then knows where it belongs.
    const hadIt: boolean[] = [];
    const stop = useCloseRequestStore.subscribe((now, before) => {
      if (now.request === before.request) return;
      hadIt.push(document.activeElement === code());
    });
    await end();
    stop();
    expect(hadIt).toEqual([true]);
    expect(names()).toEqual(["b.ts"]);
    expect(area()).not.toHaveAttribute("inert");
    await press("Cancel");
    await settle();
    expect(code()).toHaveFocus();
    expect(unsavedTabs()).toHaveLength(2);
  });
});

it("takes no text until the project is gone", async () => {
  await show();
  const end = hold(removeProject);
  await discard(project);
  expect(removeProject).toHaveBeenCalledOnce();
  expect(area()).toHaveAttribute("inert");
  const wasInert: boolean[] = [];
  const stop = useEditorStore.subscribe((now, before) => {
    if (now.tabs !== before.tabs) wasInert.push(area().hasAttribute("inert"));
  });
  await end();
  stop();
  // The files went before the area works again.
  expect(wasInert).toEqual([true]);
  expect(editor().tabs).toEqual([]);
  expect(area()).not.toHaveAttribute("inert");
});

it("leaves the files of other projects alone", async () => {
  await show();
  const [post] = await openUnsaved("p2", "post.md");
  const end = hold(pty.closePty);
  await discard(project);
  await act(async () => expect(await saveTab(post!)).toBe(true));
  await end();
  expect(editor().tabs.map(({ id }) => id)).toEqual([post]);
});

describe("quitting while a project closes", () => {
  it("names no file that went with the project", async () => {
    await show();
    await act(() => openUnsaved("p2", "post.md"));
    const end = hold(pty.closePty);
    await discard(project);
    ask(application);
    expect(names()).toEqual(["post.md"]);
    await press("Save");
    expect(await screen.findByTestId("close-application-dialog")).toBeVisible();
    expect(write.mock.calls.map(([, path]) => path)).toEqual(["post.md"]);
    await end();
    expect(editor().tabs.map(({ path }) => path)).toEqual(["post.md"]);
    await confirm("application");
    await waitFor(() => expect(destroyWindow).toHaveBeenCalledOnce());
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("asks about them when the project could not be closed", async () => {
    const id = await show();
    const end = hold(pty.closePty);
    await discard(project);
    ask(application);
    expect(question()).toBeNull();
    expect(dialog("application")).toBeVisible();
    await confirm("application");
    await end(new Error("stuck"));
    expect(destroyWindow).not.toHaveBeenCalled();
    expect(names()).toEqual(["a.ts"]);
    expect(textOf(id)).toMatch(/mine$/);
    expect(useUiStore.getState().quitting).toBe(false);
  });
});
