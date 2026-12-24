import { beforeEach, describe, expect, it, vi } from "vitest";
import type {
  GitApi,
  GitDiffResult,
  GitPlace,
  GitStatusSnapshot,
} from "@/lib/tauri/git";
import { useSessionMemory } from "@/features/sessions/sessionMemory";
import { commitMessageOf, useGitStore, type GitTarget } from "./gitStore";

const { toast } = vi.hoisted(() => ({
  toast: { error: vi.fn(), warning: vi.fn() },
}));
vi.mock("sonner", () => ({ toast }));

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((next) => {
    resolve = next;
  });
  return { promise, resolve };
}

const stash = { index: 3, id: "c0ffee", message: "WIP on main: 1a2b3c4 a" };

function status(branch: string): GitStatusSnapshot {
  return {
    isRepo: true,
    commitKey: `key of ${branch}`,
    branch,
    detachedAt: null,
    upstream: null,
    ahead: 0,
    behind: 0,
    files: [],
    hasConflicts: false,
  };
}

const at = (projectId: string, sessionId: string | null = null): GitTarget => ({
  projectId,
  sessionId,
});

/** A repository with two worktrees, of which `root` is meant. */
function place(root: string): GitPlace {
  const others = root === "/shop" ? ["/shop-fix"] : ["/shop"];
  return {
    root,
    worktrees: [root, ...others].map((each) => ({
      root: each,
      name: each.slice(1),
      branch: null,
      isMain: each === "/shop",
    })),
    work: null,
    isOfProject: false,
  };
}

function createApi(overrides: Partial<GitApi> = {}): GitApi {
  return {
    locate: vi.fn(async ({ projectId }) => place(projectId)),
    status: vi.fn(async () => status("main")),
    diffFile: vi.fn(async (projectId, path, staged): Promise<GitDiffResult> => ({
      path,
      staged,
      patch: `diff:${projectId}:${path}`,
    })),
    stage: vi.fn(async () => {}),
    unstage: vi.fn(async () => {}),
    commit: vi.fn(async () => "abc123"),
    branches: vi.fn(async () => []),
    checkout: vi.fn(async () => {}),
    createBranch: vi.fn(async () => {}),
    stashList: vi.fn(async () => [stash]),
    stashPush: vi.fn(async () => {}),
    stashPop: vi.fn(async () => {}),
    ...overrides,
  };
}

describe("gitStore", () => {
  beforeEach(() => {
    useGitStore.setState({
      target: null,
      root: null,
      worktrees: [],
      pins: {},
      drafts: {},
      seen: {},
      status: status("main"),
      branches: [],
      stashes: [],
      selectedDiff: null,
      loading: false,
      diffLoading: false,
      busy: false,
    });
  });

  it("loads branches and stashes with repository status", async () => {
    const api = createApi();
    useGitStore.getState().setApi(api);

    await useGitStore.getState().refresh(at("project-1"));

    expect(useGitStore.getState().stashes).toEqual([stash]);
    expect(api.stashList).toHaveBeenCalledWith("project-1");
  });

  it("ignores a late refresh from the previously selected project", async () => {
    const first = deferred<GitStatusSnapshot>();
    const api = createApi({
      status: vi.fn((projectId) =>
        projectId === "first"
          ? first.promise
          : Promise.resolve(status("second-branch")),
      ),
    });
    useGitStore.getState().setApi(api);

    const firstRefresh = useGitStore.getState().refresh(at("first"));
    await useGitStore.getState().refresh(at("second"));
    first.resolve(status("first-branch"));
    await firstRefresh;

    expect(useGitStore.getState().root).toBe("second");
    expect(useGitStore.getState().status.branch).toBe("second-branch");
  });

  it("loads a file diff without staging the file", async () => {
    const api = createApi();
    useGitStore.getState().setApi(api);
    await useGitStore.getState().refresh(at("project-1"));

    await useGitStore.getState().openDiff("src/app.ts", false);

    expect(api.diffFile).toHaveBeenCalledWith(
      "project-1",
      "src/app.ts",
      false,
    );
    expect(useGitStore.getState().selectedDiff?.patch).toContain("src/app.ts");
    expect(api.stage).not.toHaveBeenCalled();
  });

  it("invalidates an in-flight diff when the selected project changes", async () => {
    const pendingDiff = deferred<GitDiffResult>();
    const api = createApi({
      diffFile: vi.fn(() => pendingDiff.promise),
    });
    useGitStore.getState().setApi(api);
    await useGitStore.getState().refresh(at("first"));

    const openDiff = useGitStore
      .getState()
      .openDiff("src/first.ts", false);
    expect(useGitStore.getState().diffLoading).toBe(true);

    await useGitStore.getState().refresh(at("second"));
    expect(useGitStore.getState().diffLoading).toBe(false);
    expect(useGitStore.getState().selectedDiff).toBeNull();

    pendingDiff.resolve({
      path: "src/first.ts",
      staged: false,
      patch: "stale diff",
    });
    await openDiff;

    expect(useGitStore.getState().selectedDiff).toBeNull();
    expect(useGitStore.getState().diffLoading).toBe(false);
  });

  it("invalidates an in-flight diff when the current project refreshes", async () => {
    const pendingDiff = deferred<GitDiffResult>();
    const api = createApi({
      diffFile: vi.fn(() => pendingDiff.promise),
    });
    useGitStore.getState().setApi(api);
    await useGitStore.getState().refresh(at("project-1"));

    const openDiff = useGitStore
      .getState()
      .openDiff("src/current.ts", false);
    expect(useGitStore.getState().diffLoading).toBe(true);

    await useGitStore.getState().refresh(at("project-1"));
    expect(useGitStore.getState().diffLoading).toBe(false);

    pendingDiff.resolve({
      path: "src/current.ts",
      staged: false,
      patch: "obsolete diff",
    });
    await openDiff;

    expect(useGitStore.getState().selectedDiff).toBeNull();
  });

  it("preserves an open diff when the current project refreshes", async () => {
    const api = createApi();
    useGitStore.getState().setApi(api);
    await useGitStore.getState().refresh(at("project-1"));
    await useGitStore.getState().openDiff("src/current.ts", false);
    const selectedDiff = useGitStore.getState().selectedDiff;

    await useGitStore.getState().refresh(at("project-1"));

    expect(useGitStore.getState().selectedDiff).toEqual(selectedDiff);
    expect(useGitStore.getState().diffLoading).toBe(false);
  });

  it("clears the previous file while a newly selected diff loads", async () => {
    const nextDiff = deferred<GitDiffResult>();
    const api = createApi({
      diffFile: vi.fn((_projectId, path, staged) =>
        path === "src/next.ts"
          ? nextDiff.promise
          : Promise.resolve({
              path,
              staged,
              patch: "current diff",
            }),
      ),
    });
    useGitStore.getState().setApi(api);
    await useGitStore.getState().refresh(at("project-1"));
    await useGitStore.getState().openDiff("src/current.ts", false);

    const loadingNext = useGitStore
      .getState()
      .openDiff("src/next.ts", false);

    expect(useGitStore.getState().selectedDiff).toBeNull();
    expect(useGitStore.getState().diffLoading).toBe(true);

    nextDiff.resolve({
      path: "src/next.ts",
      staged: false,
      patch: "next diff",
    });
    await loadingNext;
  });

  it("pops the selected stash and prevents duplicate mutations", async () => {
    const pop = deferred<void>();
    const api = createApi({ stashPop: vi.fn(() => pop.promise) });
    useGitStore.getState().setApi(api);
    await useGitStore.getState().refresh(at("project-1"));

    const firstPop = useGitStore.getState().stashPop(stash);
    await useGitStore.getState().stashPop(stash);

    expect(api.stashPop).toHaveBeenCalledTimes(1);
    expect(api.stashPop).toHaveBeenCalledWith("project-1", stash);
    pop.resolve();
    await firstPop;
    expect(useGitStore.getState().busy).toBe(false);
  });

  it("reports a failed branch creation and refreshes repository state", async () => {
    const api = createApi({
      createBranch: vi.fn(async () => {
        throw new Error("checkout conflict");
      }),
    });
    useGitStore.getState().setApi(api);
    await useGitStore.getState().refresh(at("project-1"));
    vi.mocked(api.status).mockClear();

    const created = await useGitStore
      .getState()
      .createBranch("feature/review", true);

    expect(created).toBe(false);
    expect(api.status).toHaveBeenCalledWith("project-1");
    expect(useGitStore.getState().busy).toBe(false);
  });

  describe("with worktrees", () => {
    const store = () => useGitStore.getState();
    /** Where the work of each terminal is. */
    let work: Record<string, string>;
    let api: GitApi;

    beforeEach(() => {
      work = { main: "/shop", fixer: "/shop-fix" };
      api = createApi({
        locate: vi.fn(async ({ sessionId, pinned }) => {
          const own = work[sessionId ?? ""] ?? "/shop";
          const { worktrees } = place(own);
          return {
            ...place(pinned ?? own),
            work: pinned && pinned !== own ? (worktrees[0] ?? null) : null,
          };
        }),
        status: vi.fn(async (root) => status(root)),
      });
      store().setApi(api);
    });

    it("shows and changes the worktree of the selected terminal", async () => {
      await store().refresh(at("p", "main"));
      expect(store().root).toBe("/shop");

      await store().refresh(at("p", "fixer"));
      expect(store().status.branch).toBe("/shop-fix");
      await store().stage(["a.ts"]);
      expect(api.stage).toHaveBeenCalledWith("/shop-fix", ["a.ts"]);
    });

    it("keeps what it shows and acts on until the next is there", async () => {
      await store().refresh(at("p", "main"));
      const next = deferred<GitStatusSnapshot>();
      vi.mocked(api.status).mockReturnValueOnce(next.promise);
      const refresh = store().refresh(at("p", "fixer"));

      expect(store().status.branch).toBe("/shop");
      const staged = store().stage(["a.ts"]);
      expect(api.stage).toHaveBeenCalledWith("/shop", ["a.ts"]);
      next.resolve(status("/shop-fix"));
      await Promise.all([refresh, staged]);
      expect(store().root).toBe("/shop-fix");
      expect(store().status.branch).toBe("/shop-fix");
    });

    it("keeps a message that was begun with its worktree", async () => {
      await store().refresh(at("p", "main"));
      store().setCommitMessage("fix: total");
      await store().refresh(at("p", "fixer"));
      expect(commitMessageOf(store())).toBe("");
      expect(await store().commit()).toBe(false);

      await store().refresh(at("p", "main"));
      expect(commitMessageOf(store())).toBe("fix: total");
      expect(await store().commit()).toBe(true);
      expect(api.commit).toHaveBeenCalledWith(
        "/shop",
        "fix: total",
        "key of /shop",
      );
      expect(commitMessageOf(store())).toBe("");
    });

    it("stays at a worktree that is pinned until it is gone", async () => {
      await store().refresh(at("p", "main"));
      await store().pin("/shop-fix");
      expect(store().root).toBe("/shop-fix");
      await store().refresh(at("p", "main"));
      expect(store().root).toBe("/shop-fix");
      await store().refresh(at("other", "main"));
      expect(store().root).toBe("/shop");

      vi.mocked(api.locate).mockResolvedValueOnce(place("/shop"));
      await store().refresh(at("p", "main"));
      expect(store().root).toBe("/shop");
      expect(store().pins).toEqual({});
    });

    it("stays when it is asked to, and follows again afterwards", async () => {
      const target = at("p", "main");
      await store().refresh(target);
      work.main = "/shop-fix";
      await store().refresh(target, { stay: true, quietly: true });
      expect(store().root).toBe("/shop");
      expect(store().movedTo?.root).toBe("/shop-fix");
      await store().refresh(target, { quietly: true });
      expect(store().movedTo).toBeNull();
      expect(store().root).toBe("/shop-fix");
    });

    it("keeps what it shows when a quiet look fails", async () => {
      const target = at("p", "main");
      await store().refresh(target);
      vi.mocked(api.status).mockRejectedValueOnce(new Error("busy"));
      const looking = store().refresh(target, { quietly: true });
      expect(store().loading).toBe(false);
      await looking;
      expect(store().status.branch).toBe("/shop");

      vi.mocked(api.status).mockRejectedValueOnce(new Error("no access"));
      await store().refresh(target);
      expect(store().problem).toBe("no access");
      await store().refresh(target, { quietly: true });
      expect(store().problem).toBeNull();
    });

    it("commits only what the user has seen", async () => {
      await store().refresh(at("p", "main"));
      store().setCommitMessage("fix: total");
      vi.mocked(api.status).mockResolvedValue(status("other"));
      vi.mocked(api.commit).mockRejectedValueOnce({ code: "GIT_CHANGED" });
      expect(await store().commit()).toBe(false);
      expect(toast.warning).toHaveBeenCalledOnce();
      expect(commitMessageOf(store())).toBe("fix: total");
      expect(store().status.branch).toBe("other");

      await store().commit();
      expect(api.commit).toHaveBeenLastCalledWith(
        "/shop",
        "fix: total",
        "key of other",
      );
      expect(commitMessageOf(store())).toBe("");
    });

    it("keeps the key of what the user has seen", async () => {
      const target = at("p", "main");
      await store().refresh(target);
      const quietly = { quietly: true };
      const seen = store().status;
      const now = (change: Partial<GitStatusSnapshot>) =>
        vi.mocked(api.status).mockResolvedValue({ ...seen, ...change });
      // Other content in the same files, which the list does not tell.
      now({ commitKey: "two" });
      await store().refresh(target, quietly);
      expect(store().status).toBe(seen);
      now({ commitKey: "three", branch: "other" });
      await store().refresh(target, quietly);
      expect(store().status).toMatchObject({
        commitKey: "three",
        branch: "other",
      });

      useGitStore.setState({ selectedDiff: { path: "b.ts" } as never });
      now({ commitKey: "four" });
      await store().refresh(target, quietly);
      expect(store().status.commitKey).toBe("three");
      expect(store().status.branch).toBe(seen.branch);
      // Another terminal of the same folder, or the panel opened again.
      await store().refresh(at("p", "helper"));
      expect(store().status.commitKey).toBe("three");
      // The user looks again.
      await store().refresh(target, { renew: true });
      expect(store().status.commitKey).toBe("four");
    });

    it("keeps it while a message is begun, whatever else is new", async () => {
      const target = at("p", "main");
      await store().refresh(target);
      const seen = store().status;
      store().setCommitMessage("fix: total");
      vi.mocked(api.status).mockResolvedValue({
        ...seen,
        commitKey: "two",
        branch: "other",
      });
      await store().refresh(target, { quietly: true });
      expect(store().status).toMatchObject({
        commitKey: seen.commitKey,
        branch: "other",
      });
    });

    it("keeps it with the message while another worktree is shown", async () => {
      await store().refresh(at("p", "main"));
      store().setCommitMessage("fix: total");
      await store().refresh(at("p", "fixer"));
      vi.mocked(api.status).mockResolvedValue({
        ...status("/shop"),
        commitKey: "two",
      });
      await store().refresh(at("p", "main"));
      expect(store().root).toBe("/shop");
      expect(store().status.commitKey).toBe("key of /shop");
    });

    it("keeps it when something else that was tried fails", async () => {
      await store().refresh(at("p", "main"));
      store().setCommitMessage("fix: total");
      vi.mocked(api.status).mockResolvedValue({
        ...status("/shop"),
        commitKey: "two",
      });
      vi.mocked(api.createBranch).mockRejectedValueOnce(new Error("no name"));
      expect(await store().createBranch("..", true)).toBe(false);
      expect(store().status.commitKey).toBe("key of /shop");
    });

    it("reads a staged change again when it is another one meanwhile", async () => {
      const target = at("p", "main");
      await store().refresh(target);
      const old = deferred<GitDiffResult>();
      vi.mocked(api.diffFile).mockReturnValueOnce(old.promise);
      const looked = deferred<GitStatusSnapshot>();
      vi.mocked(api.status).mockReturnValueOnce(looked.promise);
      const looking = store().refresh(target, { renew: true });
      const opening = store().openDiff("a.ts", true);
      looked.resolve({ ...status("/shop"), commitKey: "two" });
      await looking;
      old.resolve({ path: "a.ts", staged: true, patch: "old" });
      await opening;
      expect(store().selectedDiff?.patch).toBe("diff:/shop:a.ts");
    });

    it("closes a change that is no longer what would be committed", async () => {
      const target = at("p", "main");
      await store().refresh(target);
      const renewed = async (staged: boolean, commitKey: string) => {
        await store().openDiff("a.ts", staged);
        const next = { ...store().status, commitKey };
        vi.mocked(api.status).mockResolvedValue(next);
        await store().refresh(target, { renew: true });
        return store().selectedDiff;
      };
      expect(await renewed(true, "two")).toBeNull();
      expect(await renewed(true, "two")).not.toBeNull();
      expect(await renewed(false, "three")).not.toBeNull();
    });

    it("takes nothing away that the user has begun with during a look", async () => {
      const target = at("p", "main");
      await store().refresh(target);
      work.main = "/shop-fix";
      const looked = deferred<GitStatusSnapshot>();
      vi.mocked(api.status).mockReturnValueOnce(looked.promise);
      let isBusy = false;
      const look = { quietly: true, isInUse: () => isBusy };
      const looking = store().refresh(target, look);
      isBusy = true;
      looked.resolve(status("/shop-fix"));
      await looking;
      expect(store().root).toBe("/shop");

      await store().refresh(target, look);
      expect(store().root).toBe("/shop");
      expect(store().movedTo?.root).toBe("/shop-fix");

      // What is not there any more cannot be kept.
      vi.mocked(api.locate).mockResolvedValueOnce(place("/shop-fix"));
      await store().refresh(target, look);
      expect(store().root).toBe("/shop-fix");
    });

    it("says where the work is while another worktree is pinned", async () => {
      await store().refresh(at("p", "main"));
      await store().pin("/shop-fix");
      expect(store().movedTo?.root).toBe("/shop");
      await store().pin(null);
      expect(store().root).toBe("/shop");
      expect(store().movedTo).toBeNull();
    });

    it("tells which session a terminal had, and where it was", async () => {
      const claude = "0b9d6a52-6c1e-4a53-9d0a-0f0c6f4f1a01";
      const memory = { claude, stopped: true, cwd: "/shop-fix" };
      useSessionMemory.setState({ entries: { main: memory } });
      await store().refresh(at("p", "main"));
      expect(api.locate).toHaveBeenLastCalledWith({
        projectId: "p",
        sessionId: "main",
        claude,
        folder: "/shop-fix",
        pinned: null,
      });
      useSessionMemory.setState({ entries: {} });
    });
  });
});
