import { invoke } from "@tauri-apps/api/core";

export interface GitFileEntry {
  path: string;
  status: string;
  staged: boolean;
  unstaged: boolean;
  untracked: boolean;
}

export interface GitBranchInfo {
  name: string;
  isCurrent: boolean;
  isRemote: boolean;
  /** The other worktree that has it checked out, where alone it can be. */
  openIn: string | null;
}

export interface GitWorktree {
  root: string;
  name: string;
  branch: string | null;
  /** The one that the repository was made with. */
  isMain: boolean;
}

export interface GitPlace {
  /** Null when the work is in no repository. */
  root: string | null;
  worktrees: GitWorktree[];
  /** Where the work of the terminal is, when another one was asked for. */
  work: GitWorktree | null;
  /** The terminal is in no repository; this is the one of the project. */
  isOfProject: boolean;
}

export interface GitLocateInput {
  projectId: string;
  /** The terminal whose work is to be shown. */
  sessionId: string | null;
  /** The Claude Code session that this terminal had last. */
  claude: string | null;
  /** Where the shell of a terminal was that the user has stopped. */
  folder: string | null;
  /** This worktree instead, as long as it is there. */
  pinned: string | null;
}

export interface GitStashInfo {
  index: number;
  /** The numbers move with every other one that is made. */
  id: string;
  message: string;
}

export interface GitStatusSnapshot {
  isRepo: boolean;
  /** Another one as soon as a commit would be another one. */
  commitKey: string;
  branch: string | null;
  /** The short name of the commit when no branch is checked out. */
  detachedAt: string | null;
  upstream: string | null;
  ahead: number;
  behind: number;
  files: GitFileEntry[];
  hasConflicts: boolean;
}

export interface GitDiffResult {
  path: string;
  staged: boolean;
  patch: string;
}

/** Every `root` is one that `locate` has named. */
export interface GitApi {
  locate: (input: GitLocateInput) => Promise<GitPlace>;
  status: (root: string) => Promise<GitStatusSnapshot>;
  diffFile: (
    root: string,
    path: string,
    staged: boolean,
  ) => Promise<GitDiffResult>;
  stage: (root: string, paths: string[]) => Promise<void>;
  unstage: (root: string, paths: string[]) => Promise<void>;
  /** Refused with `GIT_CHANGED` unless `key` is still that of the status. */
  commit: (root: string, message: string, key: string) => Promise<string>;
  branches: (root: string) => Promise<GitBranchInfo[]>;
  checkout: (root: string, name: string) => Promise<void>;
  createBranch: (
    root: string,
    name: string,
    checkout: boolean,
  ) => Promise<void>;
  stashList: (root: string) => Promise<GitStashInfo[]>;
  stashPush: (root: string, message?: string) => Promise<void>;
  stashPop: (root: string, stash: GitStashInfo) => Promise<void>;
}

export const tauriGitApi: GitApi = {
  locate: (input) => invoke<GitPlace>("git_locate", { input }),
  status: (root) =>
    invoke<GitStatusSnapshot>("git_status", { input: { root } }),
  diffFile: (root, path, staged) =>
    invoke<GitDiffResult>("git_diff_file", {
      input: { root, path, staged },
    }),
  stage: (root, paths) =>
    invoke<void>("git_stage", { input: { root, paths } }),
  unstage: (root, paths) =>
    invoke<void>("git_unstage", { input: { root, paths } }),
  commit: (root, message, key) =>
    invoke<string>("git_commit", { input: { root, message, key } }),
  branches: (root) =>
    invoke<GitBranchInfo[]>("git_branches", { input: { root } }),
  checkout: (root, name) =>
    invoke<void>("git_checkout", { input: { root, name } }),
  createBranch: (root, name, checkout) =>
    invoke<void>("git_create_branch", {
      input: { root, name, checkout },
    }),
  stashList: (root) =>
    invoke<GitStashInfo[]>("git_stash_list", { input: { root } }),
  stashPush: (root, message) =>
    invoke<void>("git_stash_push", {
      input: { root, message: message ?? null },
    }),
  stashPop: (root, { id }) =>
    invoke<void>("git_stash_pop", { input: { root, id } }),
};
