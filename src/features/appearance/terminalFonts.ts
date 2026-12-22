import type { FontsApi } from "@/lib/tauri/fonts";

/** Ships with the app, so it is the default and the first fallback. */
export const BUNDLED_TERMINAL_FONT = "jetbrains-mono";
/** The platform's own monospace font (SF Mono on macOS). */
export const SYSTEM_TERMINAL_FONT = "system-mono";

const MAX_FAMILY_LENGTH = 128;

/** Ids saved by v0.2.3 and earlier, when only four fixed fonts existed. */
const LEGACY_FONT_IDS: Record<string, string> = {
  // The web view cannot find "SF Mono" by name; ui-monospace is SF Mono.
  "sf-mono": SYSTEM_TERMINAL_FONT,
  menlo: "Menlo",
};

const BUNDLED_FAMILY = '"JetBrains Mono Variable"';
const SYSTEM_FAMILY = "ui-monospace";
const FALLBACK_FAMILIES = [
  BUNDLED_FAMILY,
  SYSTEM_FAMILY,
  "Menlo",
  "Consolas",
  '"Liberation Mono"',
  // Prompt themes and file icons live in the Private Use Area, which most
  // fonts lack; the browser falls back per glyph to these.
  '"Symbols Nerd Font Mono"',
  '"MesloLGS NF"',
  '"JetBrainsMono Nerd Font"',
  "monospace",
];

/** Built-in id or installed family name; null when the value is unusable. */
export function parseTerminalFontFamily(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const family = value.trim();
  // The name goes into a quoted CSS string.
  if (
    !family ||
    family.length > MAX_FAMILY_LENGTH ||
    /["\\\p{Cc}]/u.test(family)
  ) {
    return null;
  }
  return Object.hasOwn(LEGACY_FONT_IDS, family)
    ? LEGACY_FONT_IDS[family]
    : family;
}

export function isBuiltInTerminalFont(family: string): boolean {
  return family === BUNDLED_TERMINAL_FONT || family === SYSTEM_TERMINAL_FONT;
}

export function terminalFontStack(family: string): string {
  const primary =
    family === BUNDLED_TERMINAL_FONT
      ? BUNDLED_FAMILY
      : family === SYSTEM_TERMINAL_FONT
        ? SYSTEM_FAMILY
        : `"${family}"`;
  return [
    primary,
    ...FALLBACK_FAMILIES.filter((fallback) => fallback !== primary),
  ].join(", ");
}

const registeredFamilies = new Set<string>();

/**
 * Makes an installed family usable by the web view.
 * Resolves to false when the family is not installed.
 */
export async function loadTerminalFont(
  family: string,
  api: FontsApi,
): Promise<boolean> {
  if (isBuiltInTerminalFont(family) || registeredFamilies.has(family)) {
    return true;
  }
  const font = await api.resolveTerminalFont(family);
  if (!font) return false;
  if (font.source === "data") {
    const faces = await Promise.all(
      font.faces.map(async (face) =>
        new FontFace(family, await api.readTerminalFontFace(family, face), {
          weight: String(face.weight),
          style: face.italic ? "italic" : "normal",
        }).load(),
      ),
    );
    for (const face of faces) document.fonts.add(face);
  }
  registeredFamilies.add(family);
  return true;
}
