import { describe, expect, it } from "vitest";
import {
  chordFromKeyboardEvent,
  DEFAULT_NAVIGATOR_MODIFIERS,
  DEFAULT_SHORTCUTS,
  defaultShortcutsForPlatform,
  findConflicts,
  formatChordMac,
  formatModifierChordMac,
  isUnmodifiedTerminalKeystroke,
  isValidModifierChord,
  matchCommand,
  matchesModifierChord,
  modifierChordFromKeyboardEvent,
  normalizeKey,
  parseModifierChord,
  parseShortcutMap,
  resetShortcuts,
  upgradeLegacyMacShortcuts,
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

  it("uses Control+Option+Shift as the default navigator trigger", () => {
    expect(DEFAULT_NAVIGATOR_MODIFIERS).toEqual({
      meta: false,
      ctrl: true,
      alt: true,
      shift: true,
    });
    expect(formatModifierChordMac(DEFAULT_NAVIGATOR_MODIFIERS)).toBe("⌃⌥⇧");
  });

  it("requires at least two modifiers for navigator mode", () => {
    expect(
      isValidModifierChord({
        meta: false,
        ctrl: true,
        alt: false,
        shift: false,
      }),
    ).toBe(false);
    expect(
      isValidModifierChord({
        meta: true,
        ctrl: false,
        alt: false,
        shift: true,
      }),
    ).toBe(true);
  });

  it("captures the modifier key currently being pressed", () => {
    expect(
      modifierChordFromKeyboardEvent({
        key: "Shift",
        metaKey: false,
        ctrlKey: true,
        altKey: true,
        shiftKey: false,
      }),
    ).toEqual(DEFAULT_NAVIGATOR_MODIFIERS);
  });

  it("matches navigator modifiers exactly", () => {
    expect(
      matchesModifierChord(
        {
          key: "ArrowDown",
          metaKey: false,
          ctrlKey: true,
          altKey: true,
          shiftKey: true,
        },
        DEFAULT_NAVIGATOR_MODIFIERS,
      ),
    ).toBe(true);
    expect(
      matchesModifierChord(
        {
          key: "ArrowDown",
          metaKey: true,
          ctrlKey: true,
          altKey: true,
          shiftKey: true,
        },
        DEFAULT_NAVIGATOR_MODIFIERS,
      ),
    ).toBe(false);
  });

  it("falls back when a persisted navigator trigger is invalid", () => {
    expect(parseModifierChord({ ctrl: true })).toBeNull();
    expect(
      parseModifierChord({
        meta: true,
        ctrl: false,
        alt: true,
        shift: false,
      }),
    ).toEqual({
      meta: true,
      ctrl: false,
      alt: true,
      shift: false,
    });
  });
});

describe("commands added by an update", () => {
  it("do not take a key the user already gave to another command", () => {
    const { nextWaiting, hidePane, ...before } = DEFAULT_SHORTCUTS;
    const map = parseShortcutMap({ ...before, newTerminal: nextWaiting });
    if (!map) throw new Error("the shortcuts were not read");
    expect(map.newTerminal).toEqual(nextWaiting);
    expect(map.nextWaiting.key).toBe("");
    expect(map.hidePane).toEqual(hidePane);
    expect(findConflicts(map)).toEqual([]);
  });
});
