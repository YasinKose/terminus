import type { FolderEntry, FolderListing } from "@/lib/tauri/editor";
import { foldCase } from "@/lib/utils/foldCase";

/** What is known about the folders of a place, by path; "" is its root. */
export type KnownFolders = {
  folders: Record<string, FolderListing>;
  opened: Record<string, true>;
  /** Why a folder cannot be read. */
  problems: Record<string, string>;
};

export type EntryRow = {
  kind: "entry";
  path: string;
  name: string;
  /** From 1 on, as `aria-level`. */
  level: number;
  /** The one of `count` in its folder, from 1 on. */
  position: number;
  count: number;
  isFolder: boolean;
  isOpen: boolean;
  isIgnored: boolean;
  /** False for what leads out of the place, or is no file and no folder. */
  opens: boolean;
};

/** A line in a folder about what is not there: the rest, or everything. */
export type NoteRow = {
  kind: "cut" | "problem";
  /** Of the folder. */
  path: string;
  level: number;
  text: string | null;
};

export type TreeRow = EntryRow | NoteRow;

/** Folders can have any name, also that of something every object has. */
export const own = <T>(entries: Record<string, T>, path: string) =>
  Object.hasOwn(entries, path) ? entries[path] : undefined;

export const join = (folder: string, name: string) =>
  folder ? `${folder}/${name}` : name;

export const folderOf = (path: string) =>
  path.slice(0, Math.max(0, path.lastIndexOf("/")));

export const canOpenFolder = (entry: FolderEntry | undefined): boolean =>
  Boolean(entry?.isFolder && entry.opens);

/** All that is in sight when the tree is long enough, from top to bottom. */
export function rowsOf(known: KnownFolders): TreeRow[] {
  const rows: TreeRow[] = [];
  const addFolder = (folder: string, level: number) => {
    const text = own(known.problems, folder);
    if (text !== undefined) {
      rows.push({ kind: "problem", path: folder, level, text });
      return;
    }
    const listing = own(known.folders, folder);
    if (!listing) return;
    listing.entries.forEach((entry, index) => {
      const path = join(folder, entry.name);
      const isOpen = canOpenFolder(entry) && Boolean(own(known.opened, path));
      rows.push({
        kind: "entry",
        path,
        name: entry.name,
        level,
        position: index + 1,
        count: listing.entries.length,
        isFolder: entry.isFolder,
        isOpen,
        isIgnored: entry.isIgnored,
        opens: entry.opens,
      });
      if (isOpen) addFolder(path, level + 1);
    });
    if (listing.isCut) {
      rows.push({ kind: "cut", path: folder, level, text: null });
    }
  };
  addFolder("", 1);
  return rows;
}

const isEntry = (row: TreeRow): row is EntryRow => row.kind === "entry";
const folded = (text: string) => foldCase(text.normalize("NFC"));

/**
 * The row that letters mean, seen from another one. The same letter again goes
 * on to the next name with it; a longer word stays as long as it fits.
 */
export function typedRow(
  rows: TreeRow[],
  from: string | null,
  typed: string,
): EntryRow | undefined {
  const entries = rows.filter(isEntry);
  const at = entries.findIndex(({ path }) => path === from);
  const letters = [...folded(typed)];
  const isOneLetter = letters.every((letter) => letter === letters[0]);
  const wanted = isOneLetter ? (letters[0] ?? "") : letters.join("");
  const start = isOneLetter ? at + 1 : Math.max(0, at);
  return [...entries.slice(start), ...entries.slice(0, start)].find(
    ({ name, path }) =>
      folded(name).startsWith(wanted) && !(isOneLetter && path === from),
  );
}

/** Where the keyboard goes when its row may be gone: up, as far as needed. */
export function nearestRow(
  before: TreeRow[],
  now: TreeRow[],
  path: string | null,
): string | null {
  const left = new Set(now.filter(isEntry).map((row) => row.path));
  if (path !== null && left.has(path)) return path;
  const above = before.filter(isEntry);
  const at = above.findIndex((row) => row.path === path);
  for (const row of above.slice(0, Math.max(0, at)).reverse()) {
    if (left.has(row.path)) return row.path;
  }
  return now.find(isEntry)?.path ?? null;
}
