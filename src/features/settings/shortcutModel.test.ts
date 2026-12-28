import { describe, expect, it } from "vitest";
import en from "@/i18n/locales/en.json";
import {
  chordFromKeyboardEvent,
  chordKeys,
  DEFAULT_SHORTCUTS,
  defaultShortcutsForPlatform,
  findConflicts,
  formatChord,
  formatChordMac,
  isSwitchChord,
  isUnmodifiedTerminalKeystroke,
  matchCommand,
  normalizeKey,
  parseShortcutMap,
  resetShortcuts,
  SHORTCUT_COMMANDS,
  SHORTCUT_GROUPS,
  upgradeLegacyMacShortcuts,
  type ShortcutChord,
  type ShortcutMap,
} from "./shortcutModel";

describe("shortcutModel", () => {
  it("normalizes keys to lowercase single chars", () => {
    expect(normalizeKey("K")).toBe("k");
    expect(normalizeKey("ArrowUp")).toBe("arrowup");
    expect(normalizeKey(" ")).toBe("space");
    // The recorder gives "I" for the dotless one of a Turkish keyboard.
    expect(normalizeKey("ı")).toBe(normalizeKey("I"));
    // One key stays one letter, or it would pass for a key like Enter.
    expect(normalizeKey("ß")).toBe("ß");
    expect(normalizeKey("İ")).toHaveLength(1);
    // Two letters with one capital, "Σ".
    expect(normalizeKey("ς")).toBe(normalizeKey("σ"));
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

  it("names the keys as they are printed on the keyboard", () => {
    const { askForTerminal, focusPaneLeft } = DEFAULT_SHORTCUTS;
    expect(chordKeys(askForTerminal, "macos")).toEqual([
      "Control",
      "Option",
      "Command",
      "Enter",
    ]);
    expect(chordKeys(focusPaneLeft, "macos")).toEqual(["Option", "Command", "←"]);
    const windows = defaultShortcutsForPlatform("windows");
    expect(chordKeys(windows.commandPalette, "windows")).toEqual([
      "Ctrl",
      "Shift",
      "P",
    ]);
    expect(chordKeys(windows.nextWorkspace, "windows")).toEqual([
      "Ctrl",
      "Page Down",
    ]);
    expect(chordKeys({ ...askForTerminal, key: "" }, "macos")).toEqual([]);
  });

  it("writes arrows as arrows in the short form, too", () => {
    expect(formatChord(DEFAULT_SHORTCUTS.focusPaneUp, "macos")).toBe("⌥⌘↑");
    expect(
      formatChord(defaultShortcutsForPlatform("linux").focusPaneUp, "linux"),
    ).toBe("Alt+↑");
  });

  it("has every command in one group, with a text about what it does", () => {
    const grouped = SHORTCUT_GROUPS.flatMap(({ commands }) => commands);
    const all = SHORTCUT_COMMANDS.map(({ id }) => id);
    expect([...grouped].sort()).toEqual([...all].sort());
    const { groups, does } = en.settings.shortcuts;
    expect(Object.keys(groups).sort()).toEqual(
      SHORTCUT_GROUPS.map(({ id }) => id).sort(),
    );
    expect(Object.keys(does)).toEqual(expect.arrayContaining(all));
    expect(Object.values(does).filter((text) => !text.trim())).toEqual([]);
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

  describe("the keys of the editor", () => {
    const chord = (key: string, more: Partial<ShortcutChord>) => ({
      key,
      meta: false,
      ctrl: false,
      alt: false,
      shift: false,
      ...more,
    });

    it("are Command and E, elsewhere Control, Shift, and E, and are free", () => {
      for (const platform of ["macos", "windows", "linux", "unknown"] as const) {
        const map = defaultShortcutsForPlatform(platform);
        expect(map.toggleEditor).toEqual(
          platform === "macos"
            ? chord("e", { meta: true })
            : chord("e", { ctrl: true, shift: true }),
        );
        expect(findConflicts(map)).toEqual([]);
      }
    });

    it.each(["macos", "linux"] as const)(
      "come to who has saved shortcuts before there was an editor, on %s",
      (platform) => {
        const defaults = defaultShortcutsForPlatform(platform);
        const { toggleEditor: _new, ...before } = defaults;
        const saved = { ...before, newTerminal: chord("m", { meta: true }) };
        expect(parseShortcutMap(saved, defaults)).toEqual({
          ...saved,
          toggleEditor: defaults.toggleEditor,
        });
      },
    );

    it.each(["macos", "linux"] as const)(
      "stay with the command that the user gave them to, on %s",
      (platform) => {
        const defaults = defaultShortcutsForPlatform(platform);
        const { toggleEditor, ...before } = defaults;
        const saved = { ...before, splitVertical: toggleEditor };
        const map = parseShortcutMap(saved, defaults)!;
        expect(map.toggleEditor.key).toBe("");
        expect(matchCommand(map, toggleEditor)).toBe("splitVertical");
        expect(findConflicts(map)).toEqual([]);
      },
    );
  });

  describe("the keys of Jira", () => {
    const chord = (key: string, more: Partial<ShortcutChord>) => ({
      key,
      meta: false,
      ctrl: false,
      alt: false,
      shift: false,
      ...more,
    });
    const mac = defaultShortcutsForPlatform("macos");
    const other = defaultShortcutsForPlatform("linux");

    it("are Command and J, elsewhere Control, Shift, and O, and are free", () => {
      expect(mac.toggleJira).toEqual(chord("j", { meta: true }));
      expect(other.toggleJira).toEqual(chord("o", { ctrl: true, shift: true }));
      for (const map of [mac, other]) {
        expect(matchCommand(map, map.toggleJira)).toBe("toggleJira");
        expect(findConflicts(map)).toEqual([]);
      }
      expect(defaultShortcutsForPlatform("windows")).toEqual(other);
    });

    it.each([
      ["macos", mac],
      ["linux", other],
    ] as const)("existing chords win on upgrade, on %s", (_, defaults) => {
      const { toggleJira, ...before } = defaults;
      expect(parseShortcutMap(before, defaults)).toEqual(defaults);

      const saved = { ...before, hidePane: toggleJira };
      const upgraded = parseShortcutMap(saved, defaults)!;
      expect(upgraded.toggleJira.key).toBe("");
      expect(matchCommand(upgraded, toggleJira)).toBe("hidePane");
      // Nothing else moves.
      expect(upgraded).toEqual({ ...saved, toggleJira: upgraded.toggleJira });
      expect(findConflicts(upgraded)).toEqual([]);
    });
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
