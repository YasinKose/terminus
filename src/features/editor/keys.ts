import type { ShortcutChord } from "@/features/settings/shortcutModel";
import type { DesktopPlatform } from "@/platform/detection";

const ARROWS = new Set(["arrowup", "arrowdown", "arrowleft", "arrowright"]);
/** With Command on macOS, elsewhere with Ctrl. */
const WITH_MOD = new Set([..."fgz[]dsacvx"]);
const WITH_MOD_AND_SHIFT = new Set([..."gz"]);

/** The text of a file, with the fields that search it and go to a line. */
export const isInCode = (element: Element | null): boolean =>
  Boolean(element?.closest("[data-editor-code]"));

/** The tabs and buttons as well. */
export const isInEditor = (element: Element | null): boolean =>
  Boolean(element?.closest("[data-editor]"));

/**
 * What writing in the code needs. While it has the keyboard, no shortcut of
 * Terminus takes these keys, not even one that the user has chosen. Whoever
 * listens for shortcuts has to ask: `ShortcutHost` and `useTerminalSwitcher`.
 */
export function ownsChord(
  { key, meta, ctrl, alt, shift }: ShortcutChord,
  platform: DesktopPlatform,
): boolean {
  const isMac = platform === "macos";
  const mod = isMac ? meta : ctrl;
  if (isMac ? ctrl : meta) return false;
  // By words on macOS. Elsewhere Alt and an arrow go to another terminal.
  if (ARROWS.has(key)) return !alt || (isMac && !mod);
  if (!mod) return false;
  if (alt) return key === "g" && !shift;
  if (shift) return WITH_MOD_AND_SHIFT.has(key);
  return WITH_MOD.has(key) || (key === "y" && !isMac);
}
