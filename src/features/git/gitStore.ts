import { create } from "zustand";
import { toast } from "sonner";
import { useSessionMemory } from "@/features/sessions/sessionMemory";
import { errorCode, errorMessage, reportError } from "@/lib/errors";
import {
  tauriGitApi,
  type GitApi,
  type GitBranchInfo,
  type GitDiffResult,
  type GitLocateInput,
  type GitPlace,
  type GitStashInfo,
  type GitStatusSnapshot,
  type GitWorktree,
} from "@/lib/tauri/git";
import i18n from "@/i18n";
import { kept } from "@/lib/utils/kept";

const emptyStatus = (): GitStatusSnapshot => ({
  isRepo: false,
  commitKey: "",
  branch: null,
  detachedAt: null,
  upstream: null,
  ahead: 0,
  behind: 0,
  files: [],
  hasConflicts: false,
});

/** What the panel is asked to show the work of. */
export interface GitTarget {
  projectId: string;
  sessionId: string | null;
}

export interface GitStoreState {
  target: GitTarget | null;
  /** The worktree that everything below is about, and every action goes to. */
  root: string | null;
  /** All of its repository. */
  worktrees: GitWorktree[];
  /** The work of the terminal is there while this one is kept. */
  movedTo: GitWorktree | null;
  /** The terminal is in no repository; this is the one of the project. */
  isOfProject: boolean;
  /** Why it could not be read. */
  problem: string | null;
  /** Per project the worktree that the user wants, whatever is selected. */
  pins: Record<string, string>;
  status: GitStatusSnapshot;
  branches: GitBranchInfo[];
  stashes: GitStashInfo[];
  selectedDiff: GitDiffResult | null;
  loading: boolean;
  diffLoading: boolean;
  busy: boolean;
  /** Messages that were begun, per worktree. */
  drafts: Record<string, string>;
  /** The key of what the user has seen last, per worktree. */
  seen: Record<string, string>;
  setApi: (api: GitApi) => void;
  setCommitMessage: (message: string) => void;
  /**
   * `stay` keeps the worktree, also when the work has gone to another one.
   * `renew` is for a look that the user asked for: what they see from now on is
   * what they commit. `quietly` leaves everything there when it fails, and
   * `isInUse` tells whether they are about to do something with what a look
   * would take away.
   */
  refresh: (
    target: GitTarget | null,
    options?: {
      stay?: boolean;
      renew?: boolean;
      quietly?: boolean;
      isInUse?: () => boolean;
    },
  ) => Promise<void>;
  /** Null follows the terminal again. */
  pin: (root: string | null) => Promise<void>;
  openDiff: (path: string, staged: boolean) => Promise<void>;
  closeDiff: () => void;
  stage: (paths: string[]) => Promise<boolean>;
  unstage: (paths: string[]) => Promise<boolean>;
  commit: () => Promise<boolean>;
  checkout: (name: string) => Promise<boolean>;
  createBranch: (name: string, checkout: boolean) => Promise<boolean>;
  stashPush: () => Promise<boolean>;
  stashPop: (stash: GitStashInfo) => Promise<boolean>;
}

let api: GitApi = tauriGitApi;
/** To look only: `seen` and all else here is what the panel has shown. */
export const gitApi = (): GitApi => api;
let refreshSequence = 0;
let diffSequence = 0;
/** What is shown was looked up for this one. */
let shownFor: GitTarget | null = null;

const nothing = () => ({
  root: null,
  worktrees: [],
  movedTo: null,
  isOfProject: false,
  problem: null,
  status: emptyStatus(),
  branches: [],
  stashes: [],
  selectedDiff: null,
  diffLoading: false,
});

/** What Rust has to know to find the worktree of the work of a terminal. */
export function locateInput(
  { projectId, sessionId }: GitTarget,
  pinned: string | null,
): GitLocateInput {
  const { entries } = useSessionMemory.getState();
  const memory = sessionId ? entries[sessionId] : undefined;
  return {
    projectId,
    sessionId,
    claude: memory?.claude ?? null,
    folder: memory?.cwd ?? null,
    pinned,
  };
}

function without(entries: Record<string, string>, key: string) {
  const { [key]: _gone, ...others } = entries;
  return others;
}

/**
 * The status after a look that the user did not ask for. When it shows nothing
 * new, or they have opened a change or begun a message, the key stays that of
 * what they have seen, and a commit of anything else is refused.
 */
function lookedAt(
  { root: shown, status: known, selectedDiff, drafts, seen }: GitStoreState,
  root: string | null,
  next: GitStatusSnapshot,
): GitStatusSnapshot {
  const commitKey = root && seen[root];
  if (!commitKey) return next;
  const same = { ...next, commitKey };
  if (drafts[root]?.trim()) return same;
  if (shown !== root) return next;
  return selectedDiff || kept(known, same) === known ? same : next;
}

export function commitMessageOf(state: GitStoreState): string {
  return (state.root && state.drafts[state.root]) || "";
}

export const useGitStore = create<GitStoreState>((set, get) => {
  const mutate = async (
    label: string,
    operation: (root: string) => Promise<void>,
    after?: () => void,
  ): Promise<boolean> => {
    const { root, busy } = get();
    if (!root || busy) return false;
    set({ busy: true });
    const reload = async (renew: boolean) => {
      if (get().root === root) {
        // Unless another terminal was selected meanwhile.
        const { target } = get();
        const stay = target === shownFor;
        await get().refresh(target, { stay, renew });
      }
    };
    try {
      await operation(root);
      if (get().root === root) after?.();
      await reload(true);
      return true;
    } catch (error) {
      reportError(label, error);
      await reload(false);
      return false;
    } finally {
      set({ busy: false });
    }
  };

  return {
    ...nothing(),
    target: null,
    pins: {},
    loading: false,
    busy: false,
    drafts: {},
    seen: {},
    setApi: (next) => {
      api = next;
    },
    setCommitMessage: (message) =>
      set(({ root, drafts }) =>
        root ? { drafts: { ...drafts, [root]: message } } : {},
      ),
    refresh: async (
      target,
      { stay = false, renew = false, quietly = false, isInUse } = {},
    ) => {
      const stays = stay || Boolean(isInUse?.());
      const request = ++refreshSequence;
      const isLate = () => request !== refreshSequence;
      ++diffSequence;
      if (!target) {
        set({ ...nothing(), target: null, loading: false });
        return;
      }
      const { root: shown, pins } = get();
      // What is shown stays until the next is there, and with it where the
      // actions go. Another project has nothing to do with it.
      const isOther = get().target?.projectId !== target.projectId;
      set({
        ...(isOther ? nothing() : {}),
        target,
        loading: !quietly,
        diffLoading: false,
      });
      let place: GitPlace | null = null;
      try {
        const pinned = pins[target.projectId] ?? null;
        const staysAt = stays && !isOther ? shown : null;
        place = await api.locate(locateInput(target, staysAt ?? pinned));
        const { root, worktrees, work, isOfProject } = place;
        const [status, branches, stashes] = root
          ? await Promise.all([
              api.status(root),
              api.branches(root).catch(() => [] as GitBranchInfo[]),
              api.stashList(root).catch(() => [] as GitStashInfo[]),
            ])
          : [emptyStatus(), [], []];
        if (isLate()) return;
        // The user has begun something meanwhile.
        if (!stays && root !== shown && isInUse?.()) return;
        shownFor = target;
        set((state) => {
          const isSame = state.root === root;
          const next = renew ? status : lookedAt(state, root, status);
          const isOther = next.commitKey !== state.status.commitKey;
          // What is open must be what would be committed.
          const isDiffOver = !isSame || (state.selectedDiff?.staged && isOther);
          return {
            root,
            worktrees: kept(state.worktrees, worktrees),
            movedTo: kept(state.movedTo, work),
            isOfProject,
            problem: null,
            status: kept(state.status, next),
            seen: root ? { ...state.seen, [root]: next.commitKey } : state.seen,
            branches: kept(state.branches, branches),
            stashes: kept(state.stashes, stashes),
            loading: false,
            // Its folder is gone.
            pins:
              pinned && !stays && root !== pinned
                ? without(state.pins, target.projectId)
                : state.pins,
            ...(isDiffOver ? { selectedDiff: null, diffLoading: false } : {}),
          };
        });
      } catch (error) {
        if (isLate()) return;
        // A look that the user did not ask for does not take away what is there.
        if (quietly && get().status.isRepo) return;
        shownFor = target;
        set({
          ...nothing(),
          root: place?.root ?? null,
          worktrees: place?.worktrees ?? [],
          loading: false,
          problem: errorMessage(error),
        });
      }
    },
    pin: async (root) => {
      const { target, pins } = get();
      if (!target) return;
      const { projectId } = target;
      set({
        pins: root ? { ...pins, [projectId]: root } : without(pins, projectId),
      });
      await get().refresh(target);
    },
    openDiff: async (path, staged) => {
      const { root, status } = get();
      if (!root) return;
      const request = ++diffSequence;
      set({ selectedDiff: null, diffLoading: true });
      try {
        const selectedDiff = await api.diffFile(root, path, staged);
        if (request !== diffSequence || get().root !== root) return;
        // It was read before what would be committed now.
        if (staged && get().status.commitKey !== status.commitKey) {
          await get().openDiff(path, staged);
          return;
        }
        set({ selectedDiff, diffLoading: false });
      } catch (error) {
        if (request !== diffSequence || get().root !== root) return;
        set({ diffLoading: false });
        reportError(i18n.t("errors.loadFileDiff"), error);
      }
    },
    closeDiff: () => {
      ++diffSequence;
      set({ selectedDiff: null, diffLoading: false });
    },
    stage: async (paths) => {
      if (paths.length === 0) return false;
      return mutate(
        i18n.t("errors.stageFiles"),
        (root) => api.stage(root, paths),
        () => set({ selectedDiff: null }),
      );
    },
    unstage: async (paths) => {
      if (paths.length === 0) return false;
      return mutate(
        i18n.t("errors.unstageFiles"),
        (root) => api.unstage(root, paths),
        () => set({ selectedDiff: null }),
      );
    },
    commit: async () => {
      const message = commitMessageOf(get()).trim();
      if (!message) return false;
      let isRefused = false;
      const isDone = await mutate(
        i18n.t("errors.commit"),
        async (root) => {
          try {
            await api.commit(root, message, get().status.commitKey);
          } catch (error) {
            // Claude works in the same folder.
            if (errorCode(error) !== "GIT_CHANGED") throw error;
            toast.warning(i18n.t("git.changedMeanwhile"));
            isRefused = true;
            return;
          }
          // Also when another worktree is shown by now.
          set((state) => ({ drafts: without(state.drafts, root) }));
        },
        // Nor is it what was looked at when the commit was refused.
        () => set({ selectedDiff: null }),
      );
      return isDone && !isRefused;
    },
    checkout: async (name) => {
      if (!name) return false;
      return mutate(
        i18n.t("errors.checkoutBranch"),
        (root) => api.checkout(root, name),
        () => set({ selectedDiff: null }),
      );
    },
    createBranch: async (name, checkout) => {
      if (!name.trim()) return false;
      return mutate(i18n.t("errors.createBranch"), (root) =>
        api.createBranch(root, name.trim(), checkout),
      );
    },
    stashPush: async () => {
      return mutate(
        i18n.t("errors.stash"),
        (root) => api.stashPush(root),
        () => set({ selectedDiff: null }),
      );
    },
    stashPop: async (stash) => {
      return mutate(
        i18n.t("errors.popStash"),
        (root) => api.stashPop(root, stash),
        () => set({ selectedDiff: null }),
      );
    },
  };
});
