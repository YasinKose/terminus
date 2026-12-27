import { create } from "zustand";
import i18n from "@/i18n";
import { errorMessage } from "@/lib/errors";
import {
  tauriEditorApi,
  type EditorApi,
  type EditorPlace,
  type TextFile,
} from "@/lib/tauri/editor";
import { tauriSettingsApi } from "@/lib/tauri/settings";
import { detectDesktopPlatform } from "@/platform/detection";

const SHARE_KEY = "editor.share";
const TREE_KEY = "editor.tree";

export type EditorTab = {
  id: string;
  projectId: string;
  root: string;
  path: string;
  /** What the Git panel said about the file when it was opened there. */
  gitStatus: string | null;
  phase: "loading" | "ready" | "failed";
  /** For the user: why it could not be read, or was not saved. */
  problem: string | null;
  file: Omit<TextFile, "text" | "version" | "stamp"> | null;
  /** The version that Save may replace; null: there must be no file yet. */
  accepted: string | null;
  stamp: string | null;
  /** The text differs from the one on the disk, as far as that is known. */
  isDirty: boolean;
  isSaving: boolean;
  /** What somebody else did to the file, until the user has decided. */
  outside: { kind: "changed"; version: string } | { kind: "deleted" } | null;
  /** The version that is shown beside the text of the user. */
  difference: { version: string } | null;
};

/** A project whose files are being closed. Null: all, as Terminus quits. */
export type ClosingFiles = {
  projectId: string | null;
  /** Tabs whose text the user has agreed to lose with it. */
  givenUp: string[];
};

export type EditorStoreState = {
  isOpen: boolean;
  /** Of the space without the side panel; null until the user chose one. */
  share: number | null;
  wantsTree: boolean;
  /** Over the terminals, for want of room. */
  covers: boolean;
  /** The tree is wanted and has room. */
  showsTree: boolean;
  openedLast: "editor" | "panel";
  /** Of all projects, without their text: that is in `documents.ts`. */
  tabs: EditorTab[];
  /** Tab that is shown, per project. */
  selected: Record<string, string | null>;
  /** The user is asked whether its text is saved before it closes. */
  closingTab: string | null;
  /** From the last answer of the user on, nothing is done in these files. */
  closing: ClosingFiles[];
  setApi: (api: EditorApi) => void;
  hydrate: (settings: Record<string, unknown>) => void;
  setOpen: (isOpen: boolean) => void;
  setShare: (share: number) => void;
  setWantsTree: (wants: boolean) => void;
  /** Without a `gitStatus` the known one stays. */
  openFile: (
    place: EditorPlace,
    path: string,
    gitStatus?: string | null,
  ) => Promise<void>;
  selectTab: (id: string) => void;
  /** Asks nothing: unsaved text is gone. */
  dropTab: (id: string) => void;
  dropProject: (projectId: string) => void;
  noteEdit: (id: string, isDirty: boolean) => void;
  /**
   * Gives whether the text of the editor is on the disk now. False can come
   * without a new `problem` or `outside`: more was typed while it was written,
   * or nothing was, as the files are being closed or `signal` came before.
   */
  save: (id: string, signal?: AbortSignal) => Promise<boolean>;
};

let api: EditorApi = tauriEditorApi;
export const editorApi = (): EditorApi => api;

type Documents = typeof import("./documents");
/** CodeMirror comes with the first file, not when Terminus starts. */
let documents: Documents | null = null;
const loadDocuments = async (): Promise<Documents> =>
  (documents ??= await import("./documents"));

let lastId = 0;
/**
 * The same for two ways to write one name. The disk of macOS does not tell a
 * letter with an accent from the letter and the accent: Finder writes it as two,
 * Git as one. On other systems these are two files.
 */
export function diskName(name: string): string {
  const composed = name.normalize("NFC");
  if (composed === name) return name;
  return detectDesktopPlatform() === "macos" ? composed : name;
}

const fileKey = ({ root, path }: Pick<EditorTab, "root" | "path">) =>
  JSON.stringify([diskName(root), diskName(path)]);
/** Saves that run, per file: its tab may be a new one by now. */
const saving = new Map<string, Promise<boolean>>();

export const tabOf = (id: string): EditorTab | undefined =>
  useEditorStore.getState().tabs.find((tab) => tab.id === id);

/** What the user calls the file: its path without the folders. */
export const fileName = (path: string): string =>
  path.slice(path.lastIndexOf("/") + 1);

/** As the system of the user writes it: the path of a tab always has "/". */
export function absolutePath({
  root,
  path,
}: Pick<EditorTab, "root" | "path">): string {
  const isWindows = /^([a-z]:|\\\\)/i.test(root);
  const parts = isWindows ? path.replaceAll("/", "\\") : path;
  const separator = isWindows ? "\\" : "/";
  return /[/\\]$/.test(root) ? root + parts : root + separator + parts;
}

/** Does nothing for a tab that is gone. */
function change(id: string, next: Partial<EditorTab>): void {
  if (!tabOf(id)) return;
  useEditorStore.setState((s) => ({
    tabs: s.tabs.map((tab) => (tab.id === id ? { ...tab, ...next } : tab)),
  }));
}

function saveSetting(key: string, value: unknown): void {
  tauriSettingsApi
    .saveSetting(key, value)
    .catch((error) =>
      console.warn("could not save how the editor looks", error),
    );
}

/** Only a version that the user has seen is replaced. */
async function write(tab: EditorTab): Promise<boolean> {
  const { id, projectId, root, path, file, accepted } = tab;
  const text = documents?.stateOf(id)?.doc.toString();
  if (!documents || !file || text === undefined) return false;
  change(id, { isSaving: true });
  try {
    const written = await api.write({ projectId, root }, path, {
      text,
      lineEnding: file.lineEnding,
      hasBom: file.hasBom,
      version: accepted,
    });
    if (written.kind === "saved") {
      documents.noteOutside(id, null);
      // More may have been typed since. Nothing has when the tab is gone.
      const isDirty = documents.setBase(id, text);
      change(id, {
        accepted: written.version,
        stamp: written.stamp,
        isDirty,
        problem: null,
        outside: null,
        difference: null,
      });
      return !isDirty;
    }
    if (written.kind === "deleted") {
      documents.noteOutside(id, null);
      change(id, { outside: { kind: "deleted" }, difference: null });
      return false;
    }
    const { version } = written.file;
    if (version === null) {
      change(id, { problem: i18n.t("editor.problems.notShown") });
    } else if (version === accepted) {
      change(id, { problem: i18n.t("editor.problems.keepsChanging") });
    } else {
      documents.noteOutside(id, written.file);
      change(id, {
        outside: { kind: "changed", version },
        difference: { version },
      });
    }
    return false;
  } catch (error) {
    change(id, { problem: errorMessage(error) });
    return false;
  } finally {
    change(id, { isSaving: false });
  }
}

export const useEditorStore = create<EditorStoreState>((set, get) => ({
  isOpen: false,
  share: null,
  wantsTree: true,
  covers: false,
  showsTree: false,
  openedLast: "editor",
  tabs: [],
  selected: {},
  closingTab: null,
  closing: [],

  setApi: (next) => {
    api = next;
  },

  hydrate: (settings) => {
    const share = settings[SHARE_KEY];
    const wantsTree = settings[TREE_KEY];
    set({
      share:
        typeof share === "number" && share > 0 && share < 1 ? share : null,
      wantsTree: typeof wantsTree === "boolean" ? wantsTree : true,
    });
  },

  setOpen: (isOpen) =>
    set(isOpen ? { isOpen, openedLast: "editor" } : { isOpen }),
  setShare: (share) => {
    set({ share });
    saveSetting(SHARE_KEY, share);
  },
  setWantsTree: (wantsTree) => {
    set({ wantsTree });
    saveSetting(TREE_KEY, wantsTree);
  },

  openFile: async (place, path, gitStatus) => {
    const { projectId, root } = place;
    const key = fileKey({ root, path });
    const known = get().tabs.find(
      (tab) => tab.projectId === projectId && fileKey(tab) === key,
    );
    const id = known?.id ?? `editor-tab-${(lastId += 1)}`;
    if (!known) {
      const tab: EditorTab = {
        id,
        projectId,
        root,
        path,
        gitStatus: null,
        phase: "loading",
        problem: null,
        file: null,
        accepted: null,
        stamp: null,
        isDirty: false,
        isSaving: false,
        outside: null,
        difference: null,
      };
      set((s) => ({ tabs: [...s.tabs, tab] }));
    }
    if (gitStatus !== undefined) change(id, { gitStatus });
    get().selectTab(id);
    get().setOpen(true);
    if (known && known.phase !== "failed") return;

    change(id, { phase: "loading", problem: null });
    try {
      const [texts, read] = await Promise.all([
        loadDocuments(),
        api.read({ projectId, root }, path),
      ]);
      if (!tabOf(id)) return;
      const { text, version, stamp, ...file } = read;
      texts.openDocument(id, text);
      change(id, { phase: "ready", file, accepted: version, stamp });
    } catch (error) {
      change(id, { phase: "failed", problem: errorMessage(error) });
    }
  },

  selectTab: (id) => {
    const tab = tabOf(id);
    if (!tab) return;
    set((s) => ({ selected: { ...s.selected, [tab.projectId]: id } }));
  },

  dropTab: (id) => {
    const tab = tabOf(id);
    if (!tab) return;
    documents?.dropDocument(id);
    set((s) => {
      const tabs = s.tabs.filter((other) => other.id !== id);
      const closingTab = s.closingTab === id ? null : s.closingTab;
      if (s.selected[tab.projectId] !== id) return { tabs, closingTab };
      const row = s.tabs.filter((other) => other.projectId === tab.projectId);
      const place = row.findIndex((other) => other.id === id);
      const neighbour = row[place + 1] ?? row[place - 1];
      return {
        tabs,
        closingTab,
        selected: { ...s.selected, [tab.projectId]: neighbour?.id ?? null },
      };
    });
  },

  dropProject: (projectId) => {
    for (const tab of get().tabs) {
      if (tab.projectId === projectId) documents?.dropDocument(tab.id);
    }
    set((s) => {
      const { [projectId]: _gone, ...selected } = s.selected;
      const tabs = s.tabs.filter((tab) => tab.projectId !== projectId);
      const isAsked = tabs.some((tab) => tab.id === s.closingTab);
      return { tabs, selected, closingTab: isAsked ? s.closingTab : null };
    });
  },

  // At every key press, so it tells nobody when nothing is new.
  noteEdit: (id, isDirty) => {
    if (tabOf(id)?.isDirty !== isDirty) change(id, { isDirty });
  },

  save: async (id, signal) => {
    for (;;) {
      const tab = tabOf(id);
      if (tab?.phase !== "ready" || tab.file?.readOnly) return false;
      if (signal?.aborted || areFilesClosing(tab.projectId)) return false;
      const key = fileKey(tab);
      const other = saving.get(key);
      if (!other) {
        // Not the flag: a tab that is not on screen may have been changed.
        const isDirty = documents?.differsFromBase(id) ?? false;
        get().noteEdit(id, isDirty);
        if (!isDirty && tab.accepted !== null && !tab.outside) {
          change(id, { problem: null });
          return true;
        }
        const own = write(tab).finally(() => saving.delete(key));
        saving.set(key, own);
        return own;
      }
      await other;
    }
  },
}));

/**
 * To be asked before a tab goes. While a text is written, the present one may be
 * what the disk had before: `isDirty` is false then, and true after it.
 */
export function hasUnsavedText({ isDirty, isSaving }: EditorTab): boolean {
  return isDirty || isSaving;
}

/** The tabs of a project, or of all, whose text would be lost. */
export function unsavedTabs(projectId?: string): string[] {
  return useEditorStore
    .getState()
    .tabs.filter((tab) => projectId === undefined || tab.projectId === projectId)
    .filter(hasUnsavedText)
    .map(({ id }) => id);
}

/**
 * What the user has agreed to lose must stay what is lost. So nothing is
 * written, saved, or closed in these files until they are gone, or stay.
 */
export function areFilesClosing(
  projectId: string,
  { closing } = useEditorStore.getState(),
): boolean {
  return closing.some(
    (files) => files.projectId === null || files.projectId === projectId,
  );
}

/** Goes with its project: there is nothing left to ask about it. */
export const isGivenUp = (id: string): boolean =>
  useEditorStore.getState().closing.some(({ givenUp }) => givenUp.includes(id));

export function hidesTerminals(): boolean {
  const { isOpen, covers } = useEditorStore.getState();
  return isOpen && covers;
}

/** Closes the area only when it covers the terminals. The tabs stay. */
export function revealTerminals(): void {
  if (hidesTerminals()) useEditorStore.getState().setOpen(false);
}

export function resetEditorForTests(): void {
  const { tabs } = useEditorStore.getState();
  for (const tab of tabs) documents?.dropDocument(tab.id);
  saving.clear();
  api = tauriEditorApi;
  useEditorStore.setState(useEditorStore.getInitialState(), true);
}
