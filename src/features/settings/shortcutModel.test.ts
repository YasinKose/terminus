import { describe, expect, it } from "vitest";
import {
  chordFromKeyboardEvent,
  DEFAULT_SHORTCUTS,
  defaultShortcutsForPlatform,
  findConflicts,
  formatChordMac,
  isSwitchChord,
  isUnmodifiedTerminalKeystroke,
  matchCommand,
  normalizeKey,
  parseShortcutMap,
  resetShortcuts,
  upgradeLegacyMacShortcuts,
  type ShortcutChord,
  type ShortcutMap,
} from "./shortcutModel";

describe("shortcutModel", () => {
  it("normalizes keys to lowercase single chars", () => {
    expect(normalizeKey("K")).toBe("k");
    expect(normalizeKey("ArrowUp")).toBe("arrowup");
    expect(normalizeKey(" ")).toBe("space");
  });

  it("builds chord from keyboard event", () => {
    expect(
      chordFromKeyboardEvent({
        key: "K",
        metaKey: true,
        ctrlKey: false,
        altKey: false,
        shiftKey: false,
      }),
    ).toEqual({ key: "k", meta: true, ctrl: false, alt: false, shift: false });
  });

  it("formats macOS labels", () => {
    expect(
      formatChordMac({
        key: "k",
        meta: true,
        ctrl: false,
        alt: false,
        shift: false,
      }),
    ).toBe("⌘K");
    expect(
      formatChordMac({
        key: "d",
        meta: true,
        ctrl: false,
        alt: false,
        shift: true,
      }),
    ).toBe("⇧⌘D");
  });

  it("detects exact conflicts", () => {
    const map: ShortcutMap = {
      ...DEFAULT_SHORTCUTS,
      newTerminal: { ...DEFAULT_SHORTCUTS.commandPalette },
    };
    const conflicts = findConflicts(map);
    expect(conflicts.some((c) => c.a === "commandPalette" || c.b === "commandPalette")).toBe(
      true,
    );
  });

  it("reports no conflicts for defaults", () => {
    expect(findConflicts(DEFAULT_SHORTCUTS)).toEqual([]);
  });

  it("resets to defaults", () => {
    const mutated = { ...DEFAULT_SHORTCUTS };
    mutated.closePane = {
      key: "x",
      meta: true,
      ctrl: false,
      alt: false,
      shift: false,
    };
    expect(resetShortcuts().closePane).toEqual(DEFAULT_SHORTCUTS.closePane);
  });

  it("refuses unmodified terminal keystrokes", () => {
    expect(
      isUnmodifiedTerminalKeystroke({
        key: "a",
        meta: false,
        ctrl: false,
        alt: false,
        shift: false,
      }),
    ).toBe(true);
    expect(
      isUnmodifiedTerminalKeystroke({
        key: "a",
        meta: false,
        ctrl: false,
        alt: false,
        shift: true,
      }),
    ).toBe(true);
    expect(
      isUnmodifiedTerminalKeystroke({
        key: "a",
        meta: true,
        ctrl: false,
        alt: false,
        shift: false,
      }),
    ).toBe(false);
    expect(
      isUnmodifiedTerminalKeystroke({
        key: "escape",
        meta: false,
        ctrl: false,
        alt: false,
        shift: false,
      }),
    ).toBe(false);
  });

  it("matches commands from map", () => {
    expect(
      matchCommand(DEFAULT_SHORTCUTS, {
        key: "k",
        meta: true,
        ctrl: false,
        alt: false,
        shift: false,
      }),
    ).toBe("commandPalette");
  });

  it("parses partial stored maps with defaults fill", () => {
    const parsed = parseShortcutMap({
      commandPalette: {
        key: "p",
        meta: true,
        ctrl: false,
        alt: false,
        shift: false,
      },
    });
    expect(parsed?.commandPalette.key).toBe("p");
    expect(parsed?.newTerminal).toEqual(DEFAULT_SHORTCUTS.newTerminal);
  });

  it("fills partial stored maps with the active platform defaults", () => {
    const windowsDefaults = defaultShortcutsForPlatform("windows");
    const parsed = parseShortcutMap(
      {
        commandPalette: {
          key: "g",
          meta: false,
          ctrl: true,
          alt: false,
          shift: true,
        },
      },
      windowsDefaults,
    );

    expect(parsed?.commandPalette.key).toBe("g");
    expect(parsed?.newTerminal).toEqual(windowsDefaults.newTerminal);
    expect(parsed?.newTerminal.meta).toBe(false);
  });

  describe("saved macOS split shortcuts", () => {
    const ctrlD = { key: "d", meta: false, ctrl: true, alt: false, shift: false };
    const legacy: ShortcutMap = {
      ...DEFAULT_SHORTCUTS,
      splitHorizontal: ctrlD,
      splitVertical: { ...ctrlD, shift: true },
    };

    it("moves the old Ctrl+D defaults to Cmd+D", () => {
      expect(upgradeLegacyMacShortcuts({}, legacy)).toEqual(DEFAULT_SHORTCUTS);
    });

    it("keeps Ctrl+D when it was chosen after the change", () => {
      expect(upgradeLegacyMacShortcuts({ version: 2 }, legacy)).toEqual(legacy);
    });

    it("keeps custom splits and never creates a conflict", () => {
      const custom: ShortcutMap = {
        ...legacy,
        splitVertical: { ...ctrlD, key: "e" },
        newTerminal: { ...DEFAULT_SHORTCUTS.splitHorizontal },
      };
      expect(upgradeLegacyMacShortcuts({}, custom)).toEqual(custom);
    });
  });

  describe("the keys that go through the terminals", () => {
    const chord = (key: string, more: Partial<ShortcutChord> = {}) => ({
      key,
      meta: false,
      ctrl: false,
      alt: false,
      shift: false,
      ...more,
    });

    it("are Control and Tab everywhere", () => {
      for (const platform of ["macos", "windows", "linux"] as const) {
        const { switchTerminal } = defaultShortcutsForPlatform(platform);
        expect(switchTerminal).toEqual(chord("tab", { ctrl: true }));
      }
    });

    it("need one to hold, and keep Shift for the way back", () => {
      expect(isSwitchChord(chord("tab", { alt: true }))).toBe(true);
      expect(isSwitchChord(chord("tab", { ctrl: true, shift: true }))).toBe(false);
      expect(isSwitchChord(chord("f5"))).toBe(false);
      expect(isSwitchChord(chord(""))).toBe(false);
    });

    it("are taken with Shift, too", () => {
      const map = {
        ...DEFAULT_SHORTCUTS,
        openSettings: chord("tab", { ctrl: true, shift: true }),
      };
      expect(findConflicts(map)).toEqual([
        { a: "switchTerminal", b: "openSettings" },
      ]);
    });

    it("stay free when the user gave them to something else before", () => {
      const own = chord("tab", { ctrl: true, shift: true });
      const map = parseShortcutMap({ nextWorkspace: own });
      expect(map?.nextWorkspace).toEqual(own);
      expect(map?.switchTerminal.key).toBe("");
    });
  });
});
