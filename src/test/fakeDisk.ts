import { vi } from "vitest";
import { useGitStore } from "@/features/git/gitStore";
import type { EditorApi, FolderEntry } from "@/lib/tauri/editor";
import type { GitApi, GitFileEntry } from "@/lib/tauri/git";
import { stubEditorApi } from "./unsavedFiles";

/** A folder ends with "/"; an entry says more only when it is not a plain one. */
export type FakeEntry = string | (Partial<FolderEntry> & { name: string });

const entryOf = (entry: FakeEntry): FolderEntry => ({
  isFolder: typeof entry === "string" && entry.endsWith("/"),
  isIgnored: false,
  opens: true,
  ...(typeof entry === "string"
    ? { name: entry.replace(/\/$/, "") }
    : entry),
});

export const changedFile = (
  path: string,
  status = "modified",
): GitFileEntry => ({
  path,
  status: status === "untracked" ? "added" : status,
  staged: false,
  unstaged: true,
  untracked: status === "untracked",
});

/**
 * Folders and Git for the tree of the editor. `folders` has every one that can
 * be read, by its absolute path without a slash at the end; `changed` has the
 * changed files per root. Both can be changed later. Every file can be read.
 */
export function fakeDisk(
  folders: Record<string, FakeEntry[]>,
  changed: Record<string, GitFileEntry[]> = {},
) {
  const list = vi.fn<EditorApi["list"]>(async ({ root }, path) => {
    const found = folders[path ? `${root}/${path}` : root];
    if (!found) {
      throw { code: "FILE_OP_FAILED", message: `list ${path}: not there` };
    }
    return {
      entries: found.slice(0, 2000).map(entryOf),
      isCut: found.length > 2000,
    };
  });
  const status = vi.fn<GitApi["status"]>(async (root) => ({
    isRepo: true,
    commitKey: `key of ${root}`,
    branch: "main",
    detachedAt: null,
    upstream: null,
    ahead: 0,
    behind: 0,
    files: changed[root] ?? [],
    hasConflicts: false,
  }));
  stubEditorApi({ list });
  const git = { status };
  useGitStore.getState().setApi(git as Partial<GitApi> as GitApi);
  return { list, status };
}
