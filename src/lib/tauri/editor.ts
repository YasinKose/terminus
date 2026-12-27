import { invoke } from "@tauri-apps/api/core";

/** `root` is one that Git has named, or the folder of the project. */
export type EditorPlace = { projectId: string; root: string };

export type LineEnding = "lf" | "crLf";

/** Why a file cannot be changed here. */
export type ReadOnlyReason =
  | "tooLarge"
  | "notText"
  | "mixedLineEndings"
  | "noPermission"
  /** The text is the one of the last commit. */
  | "deleted";

export type TextFile = {
  path: string;
  /** With "\n" only. Empty when it is too large or not text. */
  text: string;
  /** Null when the bytes were not read, or not from the disk. */
  version: string | null;
  /** Null when it is not on the disk. */
  stamp: string | null;
  lineEnding: LineEnding;
  hasBom: boolean;
  byteSize: number;
  readOnly: ReadOnlyReason | null;
};

/** `version` is the one that may be replaced; null: there must be no file yet. */
export type NewText = Pick<
  TextFile,
  "text" | "lineEnding" | "hasBom" | "version"
>;

/** Only `saved` has written something. */
export type Written =
  | { kind: "saved"; version: string; stamp: string }
  | { kind: "changed"; file: TextFile }
  | { kind: "deleted" };

export type KnownFile = Pick<TextFile, "path" | "stamp" | "version">;

export type FolderEntry = {
  name: string;
  isFolder: boolean;
  isIgnored: boolean;
  opens: boolean;
};

export type FolderListing = { entries: FolderEntry[]; isCut: boolean };

/** Paths are relative to the root of the place, and "" is the root itself. */
export interface EditorApi {
  list(place: EditorPlace, path: string): Promise<FolderListing>;
  read(place: EditorPlace, path: string): Promise<TextFile>;
  write(place: EditorPlace, path: string, text: NewText): Promise<Written>;
  look(place: EditorPlace, files: KnownFile[]): Promise<KnownFile[]>;
}

export const tauriEditorApi: EditorApi = {
  list: (place, path) =>
    invoke<FolderListing>("editor_list_folder", {
      input: { ...place, path },
    }),
  read: (place, path) =>
    invoke<TextFile>("editor_read_text", { input: { ...place, path } }),
  write: (place, path, { text, lineEnding, hasBom, version }) =>
    invoke<Written>("editor_write_text", {
      input: { ...place, path, text, lineEnding, hasBom, version },
    }),
  look: (place, files) =>
    invoke<KnownFile[]>("editor_look", {
      input: {
        ...place,
        // Not the text, if there is one.
        files: files.map(({ path, stamp, version }) => ({
          path,
          stamp,
          version,
        })),
      },
    }),
};
