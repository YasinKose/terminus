import { create } from "zustand";
import { statusOf } from "@/features/git/fileStatus";
import { gitApi } from "@/features/git/gitStore";
import i18n from "@/i18n";
import { errorCode, errorMessage } from "@/lib/errors";
import type { EditorPlace, FolderListing } from "@/lib/tauri/editor";
import type { GitFileEntry } from "@/lib/tauri/git";
import { kept } from "@/lib/utils/kept";
import { areFilesClosing, diskName, editorApi } from "./editorStore";
import {
  canOpenFolder,
  folderOf,
  own,
  type KnownFolders,
} from "./treeRows";

/** The mark of a folder with changes in it. The others are a `FileStatus`. */
export const INSIDE = "inside";

type Known = KnownFolders & {
  /** What Git says, by path in the way that Git writes it; see `markOf`. */
  marks: Record<string, string>;
};

export type TreeStoreState = Known & {
  /** What all of it is about. Null while no tree is shown. */
  place: EditorPlace | null;
  /**
   * Brings back what was known about this place. Gives a function for when it
   * is not shown any more. Reads nothing: that is `renew`.
   */
  show: (place: EditorPlace) => () => void;
  /** Opens a folder, and reads it, or closes it. */
  toggle: (path: string) => Promise<void>;
  /**
   * Reads all folders in sight and asks Git again. Nothing opens, closes, or
   * is drawn again for it unless the disk has changed. Does nothing for a place
   * that is not shown. While it runs, a new one begins after it, or `joins` it.
   */
  renew: (place: EditorPlace, options?: { joins?: boolean }) => Promise<void>;
};

const nothing = (): Known => ({
  folders: {},
  opened: {},
  problems: {},
  marks: {},
});

/** Per root, while Terminus runs. What could not be read is tried again. */
const remembered = new Map<string, Known>();
/** Goes up with every other place: answers for the one before are too late. */
let showing = 0;
/** Goes up with every look at the disk. */
let lastLook = 0;
/** Per folder the look that its listing is from: an older one may end later. */
let lookOf = new Map<string, number>();
let marksFrom = 0;
type Renewing = { of: number; now: Promise<void>; next: Promise<void> | null };
let renewing: Renewing | null = null;

type Found = { path: string } & (
  | { listing: FolderListing }
  | { error: unknown }
);

const isBelow = (path: string, folder: string) => path.startsWith(`${folder}/`);

/** The known object when it says the same, in whatever order. */
function keptEntries<T>(
  known: Record<string, T>,
  next: Map<string, T>,
): Record<string, T> {
  const isSame =
    Object.keys(known).length === next.size &&
    [...next].every(([path, value]) => own(known, path) === value);
  return isSame ? known : Object.fromEntries(next);
}

/** The opened folders of which all above are open as well, with the root. */
function inSight(opened: Record<string, true>): string[] {
  const isShown = (path: string): boolean =>
    path === "" || (own(opened, path) === true && isShown(folderOf(path)));
  return ["", ...Object.keys(opened).filter(isShown)];
}

function reasonOf(path: string, error: unknown): string {
  const isGone = path === "" && errorCode(error) === "FILE_DENIED";
  return isGone ? i18n.t("editor.tree.gone") : errorMessage(error);
}

/** What is known after a look. */
function after(look: number, found: Found[], known: Known): Partial<Known> {
  const folders = new Map(Object.entries(known.folders));
  const opened = new Map(Object.entries(known.opened));
  const problems = new Map(Object.entries(known.problems));
  const news = found.filter(
    ({ path }) =>
      (path === "" || opened.has(path)) && look > (lookOf.get(path) ?? 0),
  );
  for (const one of news) {
    lookOf.set(one.path, look);
    if ("listing" in one) {
      const listing = folders.get(one.path);
      folders.set(one.path, listing ? kept(listing, one.listing) : one.listing);
      problems.delete(one.path);
    } else {
      folders.delete(one.path);
      problems.set(one.path, reasonOf(one.path, one.error));
    }
  }
  // What was opened and is not there any more is closed, with all in it.
  for (const path of [...opened.keys()]) {
    const name = path.slice(path.lastIndexOf("/") + 1);
    const entries = folders.get(folderOf(path))?.entries;
    if (!entries) continue;
    if (canOpenFolder(entries.find((entry) => entry.name === name))) continue;
    for (const entriesOf of [folders, opened, problems]) {
      for (const other of [...entriesOf.keys()]) {
        if (other === path || isBelow(other, path)) entriesOf.delete(other);
      }
    }
  }
  return {
    folders: keptEntries(known.folders, folders),
    opened: keptEntries(known.opened, opened),
    problems: keptEntries(known.problems, problems),
  };
}

function marksOf(files: GitFileEntry[]): Map<string, string> {
  const marks = new Map<string, string>();
  for (const file of files) {
    const status = statusOf(file);
    // A repository in this one is named with a "/" at the end.
    const path = file.path.replace(/\/$/, "");
    // There is no row for it.
    if (status !== "deleted") marks.set(path, status);
  }
  for (const path of [...marks.keys()]) {
    let folder = folderOf(path);
    while (folder && !marks.has(folder)) {
      marks.set(folder, INSIDE);
      folder = folderOf(folder);
    }
  }
  return marks;
}

export const markOf = (
  marks: Record<string, string>,
  path: string,
): string | null =>
  own(marks, path) ?? own(marks, diskName(path)) ?? null;

export const useTreeStore = create<TreeStoreState>((set, get) => {
  const lookAt = async (place: EditorPlace, paths: string[]): Promise<void> => {
    const isShown = showing;
    const look = ++lastLook;
    const found = await Promise.all(
      paths.map(async (path): Promise<Found> => {
        try {
          return { path, listing: await editorApi().list(place, path) };
        } catch (error) {
          return { path, error };
        }
      }),
    );
    if (isShown !== showing) return;
    // It may be gone, which only the folder that it was in can tell.
    if (!paths.includes("") && found.some((one) => "error" in one)) {
      if (areFilesClosing(place.projectId)) return;
      await lookAt(place, inSight(get().opened));
      return;
    }
    set(after(look, found, get()));
  };

  const mark = async ({ root }: EditorPlace): Promise<void> => {
    const isShown = showing;
    const look = ++lastLook;
    let marks = new Map<string, string>();
    try {
      // Not by `gitStore`: that would count as seen by the user.
      marks = marksOf((await gitApi().status(root)).files);
    } catch (error) {
      // Without a repository there are none. Else those of before stay.
      if (errorCode(error) !== "GIT_PATH_DENIED") return;
    }
    if (isShown !== showing || look < marksFrom) return;
    marksFrom = look;
    set({ marks: keptEntries(get().marks, marks) });
  };

  const leave = () => {
    const { place, folders, opened, marks } = get();
    if (place) {
      remembered.set(place.root, { folders, opened, problems: {}, marks });
    }
    showing += 1;
    lookOf = new Map();
  };

  return {
    ...nothing(),
    place: null,

    show: (place) => {
      leave();
      set({ place, ...(remembered.get(place.root) ?? nothing()) });
      return () => {
        if (get().place !== place) return;
        leave();
        set({ place: null, ...nothing() });
      };
    },

    toggle: async (path) => {
      const { place, opened, problems } = get();
      if (!place || areFilesClosing(place.projectId)) return;
      const next = new Map(Object.entries(opened));
      if (next.delete(path)) {
        const others = new Map(Object.entries(problems));
        others.delete(path);
        set({
          opened: Object.fromEntries(next),
          problems: keptEntries(problems, others),
        });
        return;
      }
      next.set(path, true);
      set({ opened: Object.fromEntries(next) });
      const shown = inSight(get().opened);
      await lookAt(
        place,
        shown.filter((other) => other === path || isBelow(other, path)),
      );
    },

    renew: async (asked, { joins = false } = {}) => {
      const { place, opened } = get();
      if (place?.projectId !== asked.projectId) return;
      if (place.root !== asked.root || areFilesClosing(place.projectId)) return;
      const running = renewing;
      if (running?.of === showing) {
        if (joins) return running.now;
        running.next ??= running.now.then(() => get().renew(asked));
        return running.next;
      }
      const look = async () => {
        try {
          await Promise.all([lookAt(place, inSight(opened)), mark(place)]);
        } finally {
          if (renewing === own) renewing = null;
        }
      };
      const own: Renewing = { of: showing, now: look(), next: null };
      renewing = own;
      return own.now;
    },
  };
});

export function resetTreeForTests(): void {
  remembered.clear();
  showing += 1;
  lookOf = new Map();
  renewing = null;
  useTreeStore.setState(useTreeStore.getInitialState(), true);
}
