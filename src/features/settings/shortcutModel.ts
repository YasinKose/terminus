import type { DesktopPlatform } from "@/platform/detection";
import i18n from "@/i18n";

export type ShortcutCommandId =
  | "commandPalette"
  | "newWorkspace"
  | "newTerminal"
  | "splitHorizontal"
  | "splitVertical"
  | "closePane"
  | "hidePane"
  | "nextWaiting"
  | "toggleWaiting"
  | "answerQuestions"
  | "switchTerminal"
  | "previousTerminal"
  | "toggleFocus"
  | "toggleZen"
  | "toggleSidebar"
  | "toggleEditor"
  | "toggleJira"
  | "nextWorkspace"
  | "prevWorkspace"
  | "openSettings"
  | "findInTerminal"
  | "findInTerminals"
  | "askForTerminal"
  | "prevCommand"
  | "nextCommand"
  | "focusPaneLeft"
  | "focusPaneRight"
  | "focusPaneUp"
  | "focusPaneDown";

export type ShortcutChord = {
  key: string;
  meta: boolean;
  ctrl: boolean;
  alt: boolean;
  shift: boolean;
};

export type ShortcutMap = Record<ShortcutCommandId, ShortcutChord>;

const UNASSIGNED: ShortcutChord = {
  key: "",
  meta: false,
  ctrl: false,
  alt: false,
  shift: false,
};

export const SHORTCUT_COMMANDS: {
  id: ShortcutCommandId;
  label: string;
}[] = [
  { id: "commandPalette", label: "Command palette" },
  { id: "newWorkspace", label: "New workspace" },
  { id: "newTerminal", label: "New terminal" },
  { id: "splitHorizontal", label: "Split horizontal" },
  { id: "splitVertical", label: "Split vertical" },
  { id: "closePane", label: "Close pane" },
  { id: "hidePane", label: "Hide terminal" },
  { id: "nextWaiting", label: "Go to the next waiting terminal" },
  { id: "toggleWaiting", label: "My agents" },
  { id: "answerQuestions", label: "Answer the questions of agents" },
  { id: "switchTerminal", label: "Switch terminal" },
  { id: "previousTerminal", label: "Go back to the previous terminal" },
  { id: "toggleFocus", label: "Focus pane" },
  { id: "toggleZen", label: "Toggle zen mode" },
  { id: "toggleSidebar", label: "Toggle sidebar" },
  { id: "toggleEditor", label: "Toggle editor" },
  { id: "toggleJira", label: "Toggle Jira" },
  { id: "nextWorkspace", label: "Next workspace" },
  { id: "prevWorkspace", label: "Previous workspace" },
  { id: "openSettings", label: "Open settings" },
  { id: "findInTerminal", label: "Find in terminal" },
  { id: "findInTerminals", label: "Search in all terminals" },
  { id: "askForTerminal", label: "Find a terminal or ask Claude" },
  { id: "prevCommand", label: "Go to the previous command" },
  { id: "nextCommand", label: "Go to the next command" },
  { id: "focusPaneLeft", label: "Focus pane on the left" },
  { id: "focusPaneRight", label: "Focus pane on the right" },
  { id: "focusPaneUp", label: "Focus pane above" },
  { id: "focusPaneDown", label: "Focus pane below" },
];

/** How the settings show them: what belongs together, the most used first. */
export const SHORTCUT_GROUPS = [
  {
    id: "terminals",
    commands: [
      "newTerminal",
      "splitHorizontal",
      "splitVertical",
      "hidePane",
      "closePane",
    ],
  },
  {
    id: "navigation",
    commands: [
      "switchTerminal",
      "previousTerminal",
      "focusPaneLeft",
      "focusPaneRight",
      "focusPaneUp",
      "focusPaneDown",
      "toggleFocus",
    ],
  },
  {
    id: "agents",
    commands: [
      "toggleWaiting",
      "nextWaiting",
      "answerQuestions",
      "askForTerminal",
    ],
  },
  {
    id: "search",
    commands: [
      "findInTerminal",
      "findInTerminals",
      "prevCommand",
      "nextCommand",
    ],
  },
  {
    id: "workspaces",
    commands: ["newWorkspace", "nextWorkspace", "prevWorkspace"],
  },
  {
    id: "app",
    commands: [
      "commandPalette",
      "openSettings",
      "toggleEditor",
      "toggleJira",
      "toggleSidebar",
      "toggleZen",
    ],
  },
] as const satisfies readonly {
  id: string;
  commands: readonly ShortcutCommandId[];
}[];

export const DEFAULT_SHORTCUTS: ShortcutMap = {
  commandPalette: { key: "k", meta: true, ctrl: false, alt: false, shift: false },
  newWorkspace: { key: "t", meta: true, ctrl: false, alt: false, shift: true },
  newTerminal: { key: "n", meta: true, ctrl: false, alt: false, shift: false },
  splitHorizontal: { key: "d", meta: true, ctrl: false, alt: false, shift: false },
  splitVertical: { key: "d", meta: true, ctrl: false, alt: false, shift: true },
  closePane: { key: "w", meta: true, ctrl: false, alt: false, shift: false },
  hidePane: { key: "h", meta: true, ctrl: false, alt: false, shift: true },
  nextWaiting: { key: "u", meta: true, ctrl: false, alt: false, shift: true },
  toggleWaiting: { key: "b", meta: true, ctrl: false, alt: false, shift: true },
  answerQuestions: { key: "enter", meta: true, ctrl: false, alt: false, shift: true },
  switchTerminal: { key: "tab", meta: false, ctrl: true, alt: false, shift: false },
  previousTerminal: { key: "j", meta: true, ctrl: false, alt: false, shift: true },
  toggleFocus: { key: "f", meta: true, ctrl: false, alt: false, shift: true },
  toggleZen: { key: "z", meta: true, ctrl: false, alt: false, shift: true },
  toggleSidebar: { key: "b", meta: true, ctrl: false, alt: false, shift: false },
  toggleEditor: { key: "e", meta: true, ctrl: false, alt: false, shift: false },
  toggleJira: { key: "j", meta: true, ctrl: false, alt: false, shift: false },
  nextWorkspace: { key: "]", meta: true, ctrl: false, alt: false, shift: false },
  prevWorkspace: { key: "[", meta: true, ctrl: false, alt: false, shift: false },
  openSettings: { key: ",", meta: true, ctrl: false, alt: false, shift: false },
  findInTerminal: { key: "f", meta: true, ctrl: false, alt: false, shift: false },
  findInTerminals: { key: "s", meta: true, ctrl: false, alt: false, shift: true },
  askForTerminal: { key: "enter", meta: true, ctrl: true, alt: true, shift: false },
  prevCommand: { key: "arrowup", meta: true, ctrl: false, alt: false, shift: true },
  nextCommand: { key: "arrowdown", meta: true, ctrl: false, alt: false, shift: true },
  focusPaneLeft: { key: "arrowleft", meta: true, ctrl: false, alt: true, shift: false },
  focusPaneRight: { key: "arrowright", meta: true, ctrl: false, alt: true, shift: false },
  focusPaneUp: { key: "arrowup", meta: true, ctrl: false, alt: true, shift: false },
  focusPaneDown: { key: "arrowdown", meta: true, ctrl: false, alt: true, shift: false },
};

/**
 * Saved with the shortcut map. Maps without it come from v0.2.4 or earlier,
 * where macOS splits defaulted to Ctrl+D and took the shell's end-of-input key.
 */
export const SHORTCUTS_VERSION = 2;

const LEGACY_MAC_SPLITS = {
  splitHorizontal: { key: "d", meta: false, ctrl: true, alt: false, shift: false },
  splitVertical: { key: "d", meta: false, ctrl: true, alt: false, shift: true },
} satisfies Partial<ShortcutMap>;

/** Moves untouched old split defaults to the new ones; custom keys stay. */
export function upgradeLegacyMacShortcuts(
  saved: unknown,
  map: ShortcutMap,
): ShortcutMap {
  if (saved && typeof saved === "object" && "version" in saved) return map;
  const next = { ...map };
  for (const id of ["splitHorizontal", "splitVertical"] as const) {
    if (!chordsEqual(map[id], LEGACY_MAC_SPLITS[id])) continue;
    const taken = Object.values(map).some((chord) =>
      chordsEqual(chord, DEFAULT_SHORTCUTS[id]),
    );
    if (!taken) next[id] = { ...DEFAULT_SHORTCUTS[id] };
  }
  return next;
}

export function defaultShortcutsForPlatform(
  platform: DesktopPlatform,
): ShortcutMap {
  if (platform === "macos") return { ...DEFAULT_SHORTCUTS };
  return {
    commandPalette: {
      key: "p",
      meta: false,
      ctrl: true,
      alt: false,
      shift: true,
    },
    newWorkspace: {
      key: "t",
      meta: false,
      ctrl: true,
      alt: false,
      shift: true,
    },
    newTerminal: {
      key: "n",
      meta: false,
      ctrl: true,
      alt: false,
      shift: true,
    },
    splitHorizontal: {
      key: "h",
      meta: false,
      ctrl: true,
      alt: true,
      shift: false,
    },
    splitVertical: {
      key: "v",
      meta: false,
      ctrl: true,
      alt: true,
      shift: false,
    },
    closePane: {
      key: "w",
      meta: false,
      ctrl: true,
      alt: false,
      shift: true,
    },
    // Ctrl+Alt keys belong to the shell: Ctrl+Alt+E expands the line in Bash.
    hidePane: { key: "h", meta: false, ctrl: true, alt: false, shift: true },
    nextWaiting: { key: "j", meta: false, ctrl: true, alt: false, shift: true },
    toggleWaiting: { key: "l", meta: false, ctrl: true, alt: false, shift: true },
    answerQuestions: { key: "a", meta: false, ctrl: true, alt: false, shift: true },
    switchTerminal: { ...DEFAULT_SHORTCUTS.switchTerminal },
    previousTerminal: { key: "k", meta: false, ctrl: true, alt: false, shift: true },
    toggleFocus: {
      key: "f",
      meta: false,
      ctrl: true,
      alt: false,
      shift: true,
    },
    toggleZen: {
      key: "z",
      meta: false,
      ctrl: true,
      alt: false,
      shift: true,
    },
    toggleSidebar: {
      key: "b",
      meta: false,
      ctrl: true,
      alt: false,
      shift: true,
    },
    toggleEditor: { key: "e", meta: false, ctrl: true, alt: false, shift: true },
    // With J it goes to the next terminal that waits.
    toggleJira: { key: "o", meta: false, ctrl: true, alt: false, shift: true },
    nextWorkspace: {
      key: "pagedown",
      meta: false,
      ctrl: true,
      alt: false,
      shift: false,
    },
    prevWorkspace: {
      key: "pageup",
      meta: false,
      ctrl: true,
      alt: false,
      shift: false,
    },
    openSettings: {
      key: ",",
      meta: false,
      ctrl: true,
      alt: false,
      shift: false,
    },
    findInTerminal: {
      key: "f",
      meta: false,
      ctrl: true,
      alt: true,
      shift: false,
    },
    findInTerminals: { key: "s", meta: false, ctrl: true, alt: false, shift: true },
    askForTerminal: { key: "enter", meta: false, ctrl: true, alt: false, shift: true },
    prevCommand: { key: "arrowup", meta: false, ctrl: true, alt: false, shift: true },
    nextCommand: { key: "arrowdown", meta: false, ctrl: true, alt: false, shift: true },
    focusPaneLeft: { key: "arrowleft", meta: false, ctrl: false, alt: true, shift: false },
    focusPaneRight: { key: "arrowright", meta: false, ctrl: false, alt: true, shift: false },
    focusPaneUp: { key: "arrowup", meta: false, ctrl: false, alt: true, shift: false },
    focusPaneDown: { key: "arrowdown", meta: false, ctrl: false, alt: true, shift: false },
  };
}

export function normalizeKey(key: string): string {
  if (key === " ") return "space";
  if (key.length === 1) {
    // The recorder goes by capitals, and "ı" has the one of "i". Not all have
    // one, and what comes back must stay a single letter.
    const upper = key.toUpperCase();
    const lower = (upper.length === 1 ? upper : key).toLowerCase();
    return lower.length === 1 ? lower : key;
  }
  const map: Record<string, string> = {
    ArrowUp: "arrowup",
    ArrowDown: "arrowdown",
    ArrowLeft: "arrowleft",
    ArrowRight: "arrowright",
    Escape: "escape",
    Enter: "enter",
    Tab: "tab",
    Backspace: "backspace",
    Delete: "delete",
  };
  return map[key] ?? key.toLowerCase();
}

export function chordFromKeyboardEvent(e: {
  key: string;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
}): ShortcutChord {
  return {
    key: normalizeKey(e.key),
    meta: e.metaKey,
    ctrl: e.ctrlKey,
    alt: e.altKey,
    shift: e.shiftKey,
  };
}

export function chordsEqual(a: ShortcutChord, b: ShortcutChord): boolean {
  return (
    a.key === b.key &&
    a.meta === b.meta &&
    a.ctrl === b.ctrl &&
    a.alt === b.alt &&
    a.shift === b.shift
  );
}

const ARROWS: Record<string, string> = {
  arrowleft: "←",
  arrowright: "→",
  arrowup: "↑",
  arrowdown: "↓",
};

function keyLabel(key: string): string {
  if (key.length === 1) return key.toUpperCase();
  if (key === "space") return i18n.t("settings.shortcuts.keys.space");
  if (key === "pageup") return i18n.t("settings.shortcuts.keys.pageUp");
  if (key === "pagedown") return i18n.t("settings.shortcuts.keys.pageDown");
  return ARROWS[key] ?? key.charAt(0).toUpperCase() + key.slice(1);
}

export function formatChordMac(chord: ShortcutChord): string {
  const parts: string[] = [];
  if (chord.ctrl) parts.push("⌃");
  if (chord.alt) parts.push("⌥");
  if (chord.shift) parts.push("⇧");
  if (chord.meta) parts.push("⌘");
  parts.push(keyLabel(chord.key));
  return parts.join("");
}

/** Each key by its name, for who does not know the signs of macOS. */
export function chordKeys(
  chord: ShortcutChord,
  platform: DesktopPlatform,
): string[] {
  if (!chord.key) return [];
  const isMac = platform === "macos";
  const parts: string[] = [];
  if (chord.ctrl) parts.push(isMac ? "Control" : "Ctrl");
  if (chord.alt) parts.push(isMac ? "Option" : "Alt");
  if (chord.shift) parts.push("Shift");
  if (chord.meta) {
    parts.push(isMac ? "Command" : platform === "windows" ? "Win" : "Super");
  }
  return [...parts, keyLabel(chord.key)];
}

export function formatChord(
  chord: ShortcutChord,
  platform: DesktopPlatform,
): string {
  if (!chord.key) return i18n.t("settings.shortcuts.unassigned");
  if (platform === "macos") return formatChordMac(chord);
  return chordKeys(chord, platform).join("+");
}

export function isUnmodifiedTerminalKeystroke(chord: ShortcutChord): boolean {
  if (chord.meta || chord.ctrl || chord.alt) return false;
  if (chord.key.length === 1) return true;
  if (chord.key === "space" || chord.key === "enter" || chord.key === "tab") {
    return true;
  }
  if (chord.key === "backspace" || chord.key === "delete") return true;
  return false;
}

/** The list stays open while the keys are held; Shift goes backwards in it. */
export function isSwitchChord(chord: ShortcutChord): boolean {
  const isHeld = chord.ctrl || chord.alt || chord.meta;
  return Boolean(chord.key) && isHeld && !chord.shift;
}

function clash(
  map: ShortcutMap,
  a: ShortcutCommandId,
  b: ShortcutCommandId,
): boolean {
  if (!map[a].key) return false;
  if (a !== "switchTerminal" && b !== "switchTerminal") {
    return chordsEqual(map[a], map[b]);
  }
  // It takes the same keys with Shift, too.
  const [first, second] = [map[a], map[b]].map((chord) => ({
    ...chord,
    shift: false,
  }));
  return chordsEqual(first!, second!);
}

export function findConflicts(
  map: ShortcutMap,
): { a: ShortcutCommandId; b: ShortcutCommandId }[] {
  const ids = Object.keys(map) as ShortcutCommandId[];
  const conflicts: { a: ShortcutCommandId; b: ShortcutCommandId }[] = [];
  for (let i = 0; i < ids.length; i++) {
    for (let j = i + 1; j < ids.length; j++) {
      const a = ids[i]!;
      const b = ids[j]!;
      if (clash(map, a, b)) {
        conflicts.push({ a, b });
      }
    }
  }
  return conflicts;
}

export function matchCommand(
  map: ShortcutMap,
  chord: ShortcutChord,
): ShortcutCommandId | null {
  for (const id of Object.keys(map) as ShortcutCommandId[]) {
    if (chordsEqual(map[id], chord)) return id;
  }
  return null;
}

export function parseShortcutMap(
  value: unknown,
  defaults: ShortcutMap = DEFAULT_SHORTCUTS,
): ShortcutMap | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const raw = value as Record<string, unknown>;
  const result = Object.fromEntries(
    SHORTCUT_COMMANDS.map(({ id }) => [id, { ...defaults[id] }]),
  ) as ShortcutMap;
  for (const cmd of SHORTCUT_COMMANDS) {
    const entry = raw[cmd.id];
    if (!entry || typeof entry !== "object") continue;
    const e = entry as Record<string, unknown>;
    if (typeof e.key !== "string") continue;
    result[cmd.id] = {
      key: normalizeKey(e.key),
      meta: Boolean(e.meta),
      ctrl: Boolean(e.ctrl),
      alt: Boolean(e.alt),
      shift: Boolean(e.shift),
    };
  }
  // A command added by an update must not take a key the user already gave to
  // another one; it stays without a key until the user picks one.
  for (const { id } of SHORTCUT_COMMANDS) {
    if (id in raw) continue;
    const taken = SHORTCUT_COMMANDS.some(
      (other) => other.id in raw && clash(result, other.id, id),
    );
    if (taken) result[id] = { ...UNASSIGNED };
  }
  return result;
}

export function resetShortcuts(): ShortcutMap {
  return { ...DEFAULT_SHORTCUTS };
}
