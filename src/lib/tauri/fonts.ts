import { invoke } from "@tauri-apps/api/core";

export type FontFaceDescriptor = { weight: number; italic: boolean };

export type ResolvedFont = {
  family: string;
  /** "data": the web view cannot see this font, so its bytes must be loaded. */
  source: "webView" | "data";
  faces: FontFaceDescriptor[];
};

export interface FontsApi {
  listTerminalFonts: () => Promise<string[]>;
  /** Resolves to null when the family is not installed. */
  resolveTerminalFont: (family: string) => Promise<ResolvedFont | null>;
  readTerminalFontFace: (
    family: string,
    face: FontFaceDescriptor,
  ) => Promise<ArrayBuffer>;
}

export const tauriFontsApi: FontsApi = {
  listTerminalFonts: () => invoke<string[]>("list_terminal_fonts"),
  resolveTerminalFont: (family) =>
    invoke<ResolvedFont | null>("resolve_terminal_font", { family }),
  readTerminalFontFace: (family, { weight, italic }) =>
    invoke<ArrayBuffer>("read_terminal_font_face", { family, weight, italic }),
};
