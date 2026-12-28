import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useGitStore } from "@/features/git/gitStore";
import { useAttentionStore } from "@/features/notifications/attention";
import { useProjectStore } from "@/features/projects/projectStore";
import {
  resetSessionMemoryForTests,
  useSessionMemory,
} from "@/features/sessions/sessionMemory";
import { useTerminalStore } from "@/features/terminal/terminalStore";
import { useUiStore } from "@/features/ui/uiStore";
import type { ProjectRecord } from "@/lib/tauri/contracts";
import type { GitApi, GitPlace } from "@/lib/tauri/git";
import { stubEditorApi } from "@/test/unsavedFiles";
import { resetEditorForTests, useEditorStore } from "./editorStore";
import { LOOK_AGAIN_MS, placeName, usePlace } from "./treePlace";
import { resetTreeForTests, useTreeStore } from "./treeStore";

const locate = vi.fn<GitApi["locate"]>();
/** The worktree that the work of a terminal is in. */
let work: Record<string, string | null>;

const placeAt = (root: string | null): GitPlace => ({
  root,
  worktrees: [],
  work: null,
  isOfProject: false,
});
const project = (id: string, canonicalPath: string): ProjectRecord => ({
  id,
  canonicalPath,
  displayName: `Project ${id}`,
  color: "#000",
  lastActiveWorkspaceId: null,
  createdAt: 0,
  updatedAt: 0,
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((next) => {
    resolve = next;
  });
  return { promise, resolve };
}

const pass = (ms = 100) =>
  act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
const setPanel = (isOpen: boolean) =>
  act(() => useUiStore.getState().setSidePanel(isOpen ? "git" : null));

type Input = {
  projectId: string;
  sessionId: string | null;
  isShown?: boolean;
};
async function show(sessionId: string | null, projectId = "p") {
  const hook = renderHook(
    ({ projectId, sessionId, isShown = true }: Input) =>
      usePlace(projectId, sessionId, isShown),
    { initialProps: { projectId, sessionId } as Input },
  );
  await pass();
  return {
    ...hook,
    root: () => hook.result.current?.root ?? null,
    select: (next: string | null, nextProject = projectId) =>
      hook.rerender({ projectId: nextProject, sessionId: next }),
    hide: (isHidden: boolean) =>
      hook.rerender({ projectId, sessionId, isShown: !isHidden }),
  };
}

beforeEach(() => {
  vi.useFakeTimers();
  resetEditorForTests();
  resetTreeForTests();
  resetSessionMemoryForTests();
  useGitStore.setState(useGitStore.getInitialState(), true);
  useUiStore.setState({ sidePanel: null, gitPanelOpen: false });
  useTerminalStore.setState({ sessions: {} });
  useAttentionStore.setState(useAttentionStore.getInitialState(), true);
  useProjectStore.setState({
    projects: [project("p", "/shop"), project("q", "/blog")],
    activeProjectId: "p",
  });
  work = { main: "/shop", fixer: "/shop-fix", notes: null };
  locate.mockReset().mockImplementation(async ({ sessionId, pinned }) =>
    placeAt(pinned ?? work[sessionId ?? "main"] ?? null),
  );
  useGitStore.getState().setApi({ locate } as Partial<GitApi> as GitApi);
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("without the Git panel", () => {
  it("is the worktree that the work of the terminal is in", async () => {
    const { result, select, root } = await show("main");
    expect(result.current).toEqual({ projectId: "p", root: "/shop" });
    select("fixer");
    // Until the next one is known, it is the one that is there.
    expect(root()).toBe("/shop");
    await pass();
    expect(root()).toBe("/shop-fix");
  });

  it("is asked for as the Git panel does it", async () => {
    useSessionMemory.setState({
      entries: { main: { claude: "c", cwd: "/shop/src", stopped: true } },
    });
    await show("main");
    expect(locate).toHaveBeenCalledExactlyOnceWith({
      projectId: "p",
      sessionId: "main",
      claude: "c",
      folder: "/shop/src",
      pinned: null,
    });
  });

  it("is the folder of the project without a repository, or when the look fails", async () => {
    const { select, root } = await show("notes");
    expect(root()).toBe("/shop");
    select("fixer");
    await pass();
    expect(root()).toBe("/shop-fix");
    locate.mockRejectedValue(new Error("no answer"));
    select("other");
    await pass();
    expect(root()).toBe("/shop");
  });

  it("is a worktree that was picked, whatever is selected", async () => {
    const { select, root } = await show("main");
    act(() => useGitStore.setState({ pins: { p: "/shop-fix", q: "/no" } }));
    await pass();
    expect(root()).toBe("/shop-fix");
    select("notes");
    await pass();
    expect(root()).toBe("/shop-fix");
    act(() => useGitStore.setState({ pins: {} }));
    await pass();
    expect(root()).toBe("/shop");
  });

  it("drops a late answer for the terminal or project before", async () => {
    const late = deferred<GitPlace>();
    const { select, root, result } = await show("main");
    locate.mockReturnValueOnce(late.promise);
    select("fixer");
    await pass();
    select("main");
    await pass();
    await act(async () => late.resolve(placeAt("/shop-fix")));
    expect(root()).toBe("/shop");

    const later = deferred<GitPlace>();
    locate.mockReturnValueOnce(later.promise);
    select("fixer");
    await pass();
    locate.mockResolvedValue(placeAt("/blog"));
    select(null, "q");
    // Never the folder of another project, not even for a moment.
    expect(result.current).toBeNull();
    await act(async () => later.resolve(placeAt("/shop-fix")));
    await pass();
    expect(result.current).toEqual({ projectId: "q", root: "/blog" });
  });

  it("is looked up again when the folder of the terminal is known, or another", async () => {
    const { root } = await show("new");
    expect(root()).toBe("/shop");
    const { ensureSession, setCwd } = useTerminalStore.getState();
    act(() => ensureSession("new", "p"));
    work.new = "/shop-fix";
    act(() => setCwd("new", "/shop-fix"));
    await pass();
    expect(root()).toBe("/shop-fix");
    work.new = "/shop";
    act(() => setCwd("new", "/shop/src"));
    await pass();
    expect(root()).toBe("/shop");
  });

  it("is looked up again when the window gets the focus", async () => {
    const { root } = await show("main");
    work.main = "/shop-fix";
    await pass(1_000);
    expect(root()).toBe("/shop");
    act(() => void window.dispatchEvent(new Event("focus")));
    await pass(0);
    expect(root()).toBe("/shop-fix");
  });

  describe("while nothing but the files that Claude edits tells where it works", () => {
    it("follows within five seconds, again and again", async () => {
      const { root } = await show("main");
      for (const next of ["/shop-fix", "/shop"]) {
        work.main = next;
        await pass(LOOK_AGAIN_MS);
        expect(root()).toBe(next);
      }
    });

    it("looks at once when Claude begins or ends something", async () => {
      act(() => useTerminalStore.getState().ensureSession("main", "p"));
      const { root } = await show("main");
      work.main = "/shop-fix";
      act(() =>
        useAttentionStore.setState({
          programs: { main: { state: "working", message: null, since: 1 } },
        }),
      );
      await pass();
      expect(root()).toBe("/shop-fix");
    });

    it("asks less often when the answer takes long, and never twice at a time", async () => {
      await show("main");
      const late = deferred<GitPlace>();
      locate.mockClear().mockReturnValueOnce(late.promise);
      await pass(LOOK_AGAIN_MS);
      await pass(1_000);
      expect(locate).toHaveBeenCalledOnce();
      await act(async () => late.resolve(placeAt("/shop")));
      // It took more than a second.
      await pass(20_000);
      expect(locate).toHaveBeenCalledOnce();
      await pass(4_000);
      expect(locate).toHaveBeenCalledTimes(2);
    });

    it("asks nothing while the window or the area is hidden", async () => {
      const { hide, root } = await show("main");
      locate.mockClear();
      const visibility = vi
        .spyOn(document, "visibilityState", "get")
        .mockReturnValue("hidden");
      await pass(3 * LOOK_AGAIN_MS);
      expect(locate).not.toHaveBeenCalled();
      visibility.mockReturnValue("visible");
      hide(true);
      await pass(3 * LOOK_AGAIN_MS);
      expect(locate).not.toHaveBeenCalled();
      expect(root()).toBe("/shop");
      work.main = "/shop-fix";
      hide(false);
      await pass();
      expect(root()).toBe("/shop-fix");
    });

    it("stays with a worktree that was picked", async () => {
      useGitStore.setState({ pins: { p: "/shop-old" } });
      const { root } = await show("main");
      work.main = "/shop-fix";
      await pass(3 * LOOK_AGAIN_MS);
      expect(root()).toBe("/shop-old");
    });

    it("stays when a look fails that nobody asked for", async () => {
      const { root } = await show("fixer");
      locate.mockRejectedValue(new Error("no answer"));
      await pass(3 * LOOK_AGAIN_MS);
      expect(root()).toBe("/shop-fix");
    });

    it("changes nothing under the hands of the user in the tree", async () => {
      const tree = document.createElement("div");
      tree.dataset.editorTree = "";
      tree.tabIndex = -1;
      document.body.append(tree);
      const { root, select } = await show("main");
      tree.focus();
      work.main = "/shop-fix";
      await pass(2 * LOOK_AGAIN_MS);
      expect(root()).toBe("/shop");
      tree.blur();
      await pass(LOOK_AGAIN_MS);
      expect(root()).toBe("/shop-fix");
      // Another terminal is the choice of the user.
      tree.focus();
      select("other");
      await pass();
      expect(root()).toBe("/shop");
      tree.remove();
    });

    it("leaves the open files where they are", async () => {
      stubEditorApi();
      const { root, result } = await show("main");
      await act(() => useEditorStore.getState().openFile(result.current!, "a.ts"));
      work.main = "/shop-fix";
      await pass(LOOK_AGAIN_MS);
      expect(root()).toBe("/shop-fix");
      expect(useEditorStore.getState().tabs.map((tab) => tab.root)).toEqual([
        "/shop",
      ]);
    });
  });

  it("is looked up again when its folder is gone", async () => {
    const { root, result } = await show("main");
    work.main = "/shop-fix";
    act(() =>
      useTreeStore.setState({ place: result.current, problems: { "": "gone" } }),
    );
    await pass();
    expect(root()).toBe("/shop-fix");
  });

  it("stays the same object while nothing changed", async () => {
    const { result, select } = await show("main");
    const { current } = result;
    act(() => void window.dispatchEvent(new Event("focus")));
    work.other = "/shop";
    select("other");
    await pass();
    expect(locate).toHaveBeenCalledTimes(3);
    expect(result.current).toBe(current);
  });

  it("asks once for terminals that the keyboard only goes past", async () => {
    const { select, root } = await show("main");
    locate.mockClear();
    for (const id of ["a", "b", "c", "fixer"]) {
      select(id);
      await pass(20);
    }
    await pass();
    expect(locate).toHaveBeenCalledOnce();
    expect(root()).toBe("/shop-fix");
  });

  it("asks nothing while the project closes", async () => {
    const { select, root } = await show("main");
    locate.mockClear();
    const closing = [{ projectId: "p", givenUp: [] }];
    act(() => useEditorStore.setState({ closing }));
    select("fixer");
    act(() => void window.dispatchEvent(new Event("focus")));
    await pass();
    expect(locate).not.toHaveBeenCalled();
    expect(root()).toBe("/shop");
    act(() => useEditorStore.setState({ closing: [] }));
    await pass();
    expect(root()).toBe("/shop-fix");
  });

  it("leaves everything that the Git panel knows as it is", async () => {
    const seen = { "/shop": "key" };
    useGitStore.setState({ seen });
    const before = useGitStore.getState();
    const { select } = await show("main");
    select("fixer");
    await pass();
    expect(useGitStore.getState()).toBe(before);
    expect(useGitStore.getState().seen).toBe(seen);
  });
});

describe("with the Git panel", () => {
  const target = { projectId: "p", sessionId: "main" };

  it("is exactly the worktree of the panel, also when the terminal has moved on", async () => {
    useGitStore.setState({ target, root: "/shop-fix" });
    const { root, select } = await show("main");
    expect(root()).toBe("/shop");
    locate.mockClear();
    setPanel(true);
    // In the same drawing, or both would be side by side.
    expect(root()).toBe("/shop-fix");
    select("notes");
    act(() => void window.dispatchEvent(new Event("focus")));
    await pass();
    expect(root()).toBe("/shop-fix");
    act(() => useGitStore.setState({ root: "/shop" }));
    expect(root()).toBe("/shop");
    expect(locate).not.toHaveBeenCalled();
  });

  it("follows the terminal again when the panel closes", async () => {
    useGitStore.setState({ target, root: "/shop-fix" });
    setPanel(true);
    const { root } = await show("main");
    const seen: (string | null)[] = [];
    setPanel(false);
    seen.push(root());
    await pass();
    seen.push(root());
    expect(seen).toEqual(["/shop-fix", "/shop"]);
  });

  it("stays while the panel is still looking, and is the project without a repository", async () => {
    const { root } = await show("fixer");
    setPanel(true);
    expect(root()).toBe("/shop-fix");
    act(() => useGitStore.setState({ target, root: null, loading: true }));
    expect(root()).toBe("/shop-fix");
    act(() => useGitStore.setState({ loading: false }));
    expect(root()).toBe("/shop");
  });

  it("is not the worktree that the panel shows for another project", async () => {
    useGitStore.setState({
      target: { projectId: "q", sessionId: null },
      root: "/blog",
    });
    setPanel(true);
    const { result, root } = await show("main");
    expect(result.current).toBeNull();
    act(() => useGitStore.setState({ target, root: "/shop" }));
    expect(root()).toBe("/shop");
  });
});

describe("placeName", () => {
  it("is the project at its own folder, else the name of the worktree", () => {
    const [shop] = useProjectStore.getState().projects;
    expect(placeName("/shop", shop)).toBe("Project p");
    expect(placeName("/w/shop-fix", shop)).toBe("shop-fix");
    expect(placeName("C:\\w\\shop-fix", undefined)).toBe("shop-fix");
    expect(placeName("/", undefined)).toBe("/");
  });
});
