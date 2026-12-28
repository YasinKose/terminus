import { describe, expect, it } from "vitest";
import {
  chordFromKeyboardEvent,
  type ShortcutChord,
} from "@/features/settings/shortcutModel";
import type { DesktopPlatform } from "@/platform/detection";
import { ownsChord } from "./keys";

const MODIFIERS = ["Mod", "Shift", "Alt", "Meta", "Ctrl"];

/** "Mod+Shift+G", with Command for Mod on macOS and Ctrl elsewhere. */
function chord(keys: string, platform: DesktopPlatform): ShortcutChord {
  const parts = keys.split("+");
  const has = (name: string) => parts.includes(name);
  const isMac = platform === "macos";
  return chordFromKeyboardEvent({
    key: parts.find((part) => !MODIFIERS.includes(part))!,
    metaKey: has("Meta") || (isMac && has("Mod")),
    ctrlKey: has("Ctrl") || (!isMac && has("Mod")),
    altKey: has("Alt"),
    shiftKey: has("Shift"),
  });
}

const owned = (keys: string[], platform: DesktopPlatform) =>
  keys.filter((one) => ownsChord(chord(one, platform), platform));

const arrows = (modifiers: string) =>
  ["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].map(
    (key) => modifiers + key,
  );

/** What deletes, and what goes to the ends of a line or of the text. */
const others = (modifiers: string) =>
  ["Backspace", "Delete", "Home", "End"].map((key) => modifiers + key);

const EVERYWHERE = [
  ..."fgz[]dsacvx".split("").map((key) => `Mod+${key}`),
  "Mod+Shift+G",
  "Mod+Shift+Z",
  "Mod+Alt+g",
  ...arrows(""),
  ...arrows("Shift+"),
  ...arrows("Mod+"),
  ...arrows("Mod+Shift+"),
  ...others("Shift+"),
  ...others("Mod+"),
  ...others("Mod+Shift+"),
];

const NOWHERE = [
  "Mod+k",
  "Mod+e",
  "Mod+w",
  "Mod+t",
  "Mod+,",
  "Mod+Enter",
  "Mod+Shift+U",
  "Mod+Shift+E",
  "Mod+Shift+F",
  "Mod+Shift+S",
  "Mod+Shift+D",
  "Mod+Alt+f",
  "Mod+Alt+Shift+G",
  "Meta+Ctrl+f",
  "Alt+f",
  "f",
  "F5",
  "Escape",
  ...arrows("Mod+Alt+"),
  ...arrows("Meta+Ctrl+"),
  ...others("Mod+Alt+"),
  "Mod+PageUp",
];

describe("the keys of the code", () => {
  it.each(["macos", "windows", "linux", "unknown"] as const)(
    "are those of an editor on %s",
    (platform) => {
      expect(owned(EVERYWHERE, platform)).toEqual(EVERYWHERE);
      expect(owned(NOWHERE, platform)).toEqual([]);
    },
  );

  it("go by words with Option on macOS; elsewhere Alt goes to a terminal", () => {
    const keys = [...arrows("Alt+"), ...arrows("Alt+Shift+"), ...others("Alt+")];
    expect(owned(keys, "macos")).toEqual(keys);
    expect(owned(keys, "windows")).toEqual([]);
    expect(owned(keys, "linux")).toEqual([]);
  });

  it("do again with Y, but not on macOS", () => {
    expect(owned(["Mod+y"], "windows")).toEqual(["Mod+y"]);
    expect(owned(["Mod+y"], "linux")).toEqual(["Mod+y"]);
    expect(owned(["Mod+y"], "macos")).toEqual([]);
  });

  it("take the modifier of the system only", () => {
    expect(owned(["Ctrl+s", "Ctrl+d", "Ctrl+ArrowUp"], "macos")).toEqual([]);
    expect(owned(["Meta+s", "Meta+d", "Meta+ArrowUp"], "linux")).toEqual([]);
  });
});
