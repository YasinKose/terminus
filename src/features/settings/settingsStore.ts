import { create } from "zustand";
import {
  tauriSettingsApi,
  type SettingsApi,
} from "@/lib/tauri/settings";
import {
  DEFAULT_NAVIGATOR_MODIFIERS,
  defaultShortcutsForPlatform,
  findConflicts,
  isValidModifierChord,
  isUnmodifiedTerminalKeystroke,
  parseModifierChord,
  parseShortcutMap,
  resetShortcuts,
  SHORTCUTS_VERSION,
  upgradeLegacyMacShortcuts,
  type ModifierChord,
  type ShortcutChord,
  type ShortcutCommandId,
  type ShortcutMap,
} from "./shortcutModel";
import {
  OPTION_AS_META,
  type OptionAsMeta,
} from "@/features/terminal/optionKey";
import { EDITORS, type EditorId } from "@/lib/tauri/files";
import { detectDesktopPlatform } from "@/platform/detection";
import {
  default as i18n,
  changeLanguage,
  detectSystemLanguage,
  parseSupportedLanguage,
  type SupportedLanguage,
} from "@/i18n";

const SHORTCUTS_KEY = "shortcuts";
const NAVIGATOR_MODIFIERS_KEY = "shortcuts.navigatorModifiers";
const CONFIRM_TERMINAL_CLOSE_KEY = "confirmClose.terminal";
const CONFIRM_WORKSPACE_CLOSE_KEY = "confirmClose.workspace";
const LANGUAGE_KEY = "ui.language";
const AUTOMATIC_UPDATE_CHECK_KEY = "updates.automaticCheck";
const NOTIFICATION_MODE_KEY = "notifications.mode";
const NOTIFY_BLOCKED_KEY = "notifications.blocked";
const NOTIFY_FINISHED_KEY = "notifications.finished";
const CLAUDE_SKIP_PERMISSIONS_KEY = "claude.skipPermissions";
const OPTION_AS_META_KEY = "terminal.optionAsMeta";
const EDITOR_KEY = "files.editor";

/** `unfocused`: only about panes the user is not working in. */
export const NOTIFICATION_MODES = ["unfocused", "always", "off"] as const;
export type NotificationMode = (typeof NOTIFICATION_MODES)[number];

export interface SettingsStoreState {
  shortcuts: ShortcutMap;
  navigatorModifiers: ModifierChord;
  shortcutRecording: boolean;
  settingsOpen: boolean;
  settingsTab:
    | "profiles"
    | "shortcuts"
    | "confirmations"
    | "appearance"
    | "notifications"
    | "terminal"
    | "claude"
    | "updates";
  zenMode: boolean;
  confirmTerminalClose: boolean;
  confirmWorkspaceClose: boolean;
  automaticUpdateCheck: boolean;
  notificationMode: NotificationMode;
  notifyBlocked: boolean;
  notifyFinished: boolean;
  /** Claude sessions go on without asking before they do something. */
  claudeSkipPermissions: boolean;
  optionAsMeta: OptionAsMeta;
  /** What opens files of the output; null until the user chose one. */
  editor: EditorId | null;
  language: SupportedLanguage;
  setApi: (api: SettingsApi) => void;
  setShortcutRecording: (recording: boolean) => void;
  hydrateFromBootstrap: (settings: Record<string, unknown>) => void;
  setSettingsOpen: (open: boolean) => void;
  setSettingsTab: (tab: SettingsStoreState["settingsTab"]) => void;
  setZenMode: (on: boolean) => void;
  toggleZenMode: () => void;
  setConfirmTerminalClose: (confirm: boolean) => Promise<void>;
  setConfirmWorkspaceClose: (confirm: boolean) => Promise<void>;
  setAutomaticUpdateCheck: (automatic: boolean) => Promise<void>;
  setNotificationMode: (mode: NotificationMode) => Promise<void>;
  setNotifyBlocked: (notify: boolean) => Promise<void>;
  setNotifyFinished: (notify: boolean) => Promise<void>;
  setClaudeSkipPermissions: (skip: boolean) => Promise<void>;
  setOptionAsMeta: (which: OptionAsMeta) => Promise<void>;
  setEditor: (editor: EditorId) => Promise<void>;
  setLanguage: (language: SupportedLanguage) => Promise<void>;
  setShortcut: (
    id: ShortcutCommandId,
    chord: ShortcutChord,
  ) => Promise<{ ok: true } | { ok: false; reason: string }>;
  setNavigatorModifiers: (
    chord: ModifierChord,
  ) => Promise<{ ok: true } | { ok: false; reason: string }>;
  resetAllShortcuts: () => Promise<void>;
}

let api: SettingsApi = tauriSettingsApi;

export const useSettingsStore = create<SettingsStoreState>((set, get) => ({
  shortcuts: defaultShortcutsForPlatform(detectDesktopPlatform()),
  navigatorModifiers: { ...DEFAULT_NAVIGATOR_MODIFIERS },
  shortcutRecording: false,
  settingsOpen: false,
  settingsTab: "shortcuts",
  zenMode: false,
  confirmTerminalClose: true,
  confirmWorkspaceClose: true,
  automaticUpdateCheck: true,
  notificationMode: "unfocused",
  notifyBlocked: true,
  notifyFinished: true,
  claudeSkipPermissions: false,
  optionAsMeta: "off",
  editor: null,
  language: detectSystemLanguage(),

  setApi: (next) => {
    api = next;
  },
  setShortcutRecording: (recording) => set({ shortcutRecording: recording }),

  hydrateFromBootstrap: (settings) => {
    const platform = detectDesktopPlatform();
    const saved = parseShortcutMap(
      settings[SHORTCUTS_KEY],
      defaultShortcutsForPlatform(platform),
    );
    const parsed =
      saved && platform === "macos"
        ? upgradeLegacyMacShortcuts(settings[SHORTCUTS_KEY], saved)
        : saved;
    const navigatorModifiers = parseModifierChord(
      settings[NAVIGATOR_MODIFIERS_KEY],
    );
    const confirmTerminalClose = settings[CONFIRM_TERMINAL_CLOSE_KEY];
    const confirmWorkspaceClose = settings[CONFIRM_WORKSPACE_CLOSE_KEY];
    const savedLanguage = settings[LANGUAGE_KEY];
    const language =
      typeof savedLanguage === "string"
        ? (parseSupportedLanguage(savedLanguage) ?? detectSystemLanguage())
        : detectSystemLanguage();
    void changeLanguage(language);
    set({
      ...(parsed ? { shortcuts: parsed } : {}),
      navigatorModifiers:
        navigatorModifiers ?? { ...DEFAULT_NAVIGATOR_MODIFIERS },
      confirmTerminalClose:
        typeof confirmTerminalClose === "boolean"
          ? confirmTerminalClose
          : true,
      confirmWorkspaceClose:
        typeof confirmWorkspaceClose === "boolean"
          ? confirmWorkspaceClose
          : true,
      automaticUpdateCheck: settings[AUTOMATIC_UPDATE_CHECK_KEY] !== false,
      notificationMode:
        NOTIFICATION_MODES.find(
          (mode) => mode === settings[NOTIFICATION_MODE_KEY],
        ) ?? "unfocused",
      notifyBlocked: settings[NOTIFY_BLOCKED_KEY] !== false,
      notifyFinished: settings[NOTIFY_FINISHED_KEY] !== false,
      claudeSkipPermissions: settings[CLAUDE_SKIP_PERMISSIONS_KEY] === true,
      optionAsMeta:
        OPTION_AS_META.find((which) => which === settings[OPTION_AS_META_KEY]) ??
        "off",
      editor: EDITORS.find((editor) => editor === settings[EDITOR_KEY]) ?? null,
      language,
    });
  },

  setSettingsOpen: (open) => set({ settingsOpen: open }),
  setSettingsTab: (tab) => set({ settingsTab: tab }),
  setZenMode: (on) => set({ zenMode: on }),
  toggleZenMode: () => set((s) => ({ zenMode: !s.zenMode })),
  setConfirmTerminalClose: async (confirm) => {
    await api.saveSetting(CONFIRM_TERMINAL_CLOSE_KEY, confirm);
    set({ confirmTerminalClose: confirm });
  },
  setConfirmWorkspaceClose: async (confirm) => {
    await api.saveSetting(CONFIRM_WORKSPACE_CLOSE_KEY, confirm);
    set({ confirmWorkspaceClose: confirm });
  },
  setAutomaticUpdateCheck: async (automatic) => {
    await api.saveSetting(AUTOMATIC_UPDATE_CHECK_KEY, automatic);
    set({ automaticUpdateCheck: automatic });
  },
  setNotificationMode: async (mode) => {
    await api.saveSetting(NOTIFICATION_MODE_KEY, mode);
    set({ notificationMode: mode });
  },
  setNotifyBlocked: async (notify) => {
    await api.saveSetting(NOTIFY_BLOCKED_KEY, notify);
    set({ notifyBlocked: notify });
  },
  setNotifyFinished: async (notify) => {
    await api.saveSetting(NOTIFY_FINISHED_KEY, notify);
    set({ notifyFinished: notify });
  },
  setClaudeSkipPermissions: async (skip) => {
    await api.saveSetting(CLAUDE_SKIP_PERMISSIONS_KEY, skip);
    set({ claudeSkipPermissions: skip });
  },
  setOptionAsMeta: async (which) => {
    await api.saveSetting(OPTION_AS_META_KEY, which);
    set({ optionAsMeta: which });
  },
  setEditor: async (editor) => {
    await api.saveSetting(EDITOR_KEY, editor);
    set({ editor });
  },
  setLanguage: async (language) => {
    await api.saveSetting(LANGUAGE_KEY, language);
    await changeLanguage(language);
    set({ language });
  },

  setShortcut: async (id, chord) => {
    if (isUnmodifiedTerminalKeystroke(chord)) {
      return {
        ok: false,
        reason: i18n.t("settings.shortcuts.messages.unmodified"),
      };
    }
    const next: ShortcutMap = { ...get().shortcuts, [id]: chord };
    const conflicts = findConflicts(next);
    if (conflicts.length > 0) {
      return {
        ok: false,
        reason: i18n.t("settings.shortcuts.messages.conflict"),
      };
    }
    await api.saveSetting(SHORTCUTS_KEY, { ...next, version: SHORTCUTS_VERSION });
    set({ shortcuts: next });
    return { ok: true };
  },

  setNavigatorModifiers: async (chord) => {
    if (!isValidModifierChord(chord)) {
      return {
        ok: false,
        reason: i18n.t("settings.shortcuts.messages.twoModifiers"),
      };
    }
    await api.saveSetting(NAVIGATOR_MODIFIERS_KEY, chord);
    set({ navigatorModifiers: chord });
    return { ok: true };
  },

  resetAllShortcuts: async () => {
    const next =
      detectDesktopPlatform() === "macos"
        ? resetShortcuts()
        : defaultShortcutsForPlatform(detectDesktopPlatform());
    const navigatorModifiers = { ...DEFAULT_NAVIGATOR_MODIFIERS };
    await Promise.all([
      api.saveSetting(SHORTCUTS_KEY, { ...next, version: SHORTCUTS_VERSION }),
      api.saveSetting(NAVIGATOR_MODIFIERS_KEY, navigatorModifiers),
    ]);
    set({ shortcuts: next, navigatorModifiers });
  },
}));
