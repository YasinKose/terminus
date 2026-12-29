import { create } from "zustand";
import {
  tauriSettingsApi,
  type SettingsApi,
} from "@/lib/tauri/settings";
import {
  defaultShortcutsForPlatform,
  findConflicts,
  isSwitchChord,
  isUnmodifiedTerminalKeystroke,
  parseShortcutMap,
  resetShortcuts,
  SHORTCUTS_VERSION,
  upgradeLegacyMacShortcuts,
  type ShortcutChord,
  type ShortcutCommandId,
  type ShortcutMap,
} from "./shortcutModel";
import {
  OPTION_AS_META,
  type OptionAsMeta,
} from "@/features/terminal/optionKey";
import {
  folderKey,
  parseJiraFolders,
  type JiraFolders,
} from "@/features/jira/folders";
import {
  parseJiraProjects,
  type JiraProjects,
} from "@/features/jira/issueKeys";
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
/**
 * Not the key of before 0.5.0: who turned that question off did not know yet
 * that it would also offer to stop the terminal.
 */
const CONFIRM_TERMINAL_CLOSE_KEY = "confirmClose.stopOrClose";
/** Not the key of before 0.8.1, for the same reason. */
const CONFIRM_WORKSPACE_CLOSE_KEY = "confirmClose.stopOrCloseWorkspace";
const LANGUAGE_KEY = "ui.language";
const AUTOMATIC_UPDATE_CHECK_KEY = "updates.automaticCheck";
const NOTIFICATION_MODE_KEY = "notifications.mode";
const NOTIFY_BLOCKED_KEY = "notifications.blocked";
const NOTIFY_FINISHED_KEY = "notifications.finished";
const CLAUDE_SKIP_PERMISSIONS_KEY = "claude.skipPermissions";
const OPTION_AS_META_KEY = "terminal.optionAsMeta";
const EDITOR_KEY = "files.editor";
const JIRA_FOLDERS_KEY = "jira.folders";
const JIRA_PROJECTS_KEY = "jira.projects";
/** Rust follows this one itself, from the start of Terminus. */
const KEEP_AWAKE_KEY = "system.keepAwake";

/** `unfocused`: only about panes the user is not working in. */
export const NOTIFICATION_MODES = ["unfocused", "always", "off"] as const;
export type NotificationMode = (typeof NOTIFICATION_MODES)[number];

export interface SettingsStoreState {
  shortcuts: ShortcutMap;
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
  /** Where Claude works on the issues of a Jira project. It can be gone. */
  jiraFolders: JiraFolders;
  /** What tells the key of an issue from other text, without asking Jira. */
  jiraProjects: JiraProjects;
  /** The computer does not go to sleep by itself while Terminus is open. */
  keepAwake: boolean;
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
  /** `project` is that of Jira, `projectId` the one of Terminus. */
  setJiraFolder: (
    site: string,
    project: string,
    projectId: string,
  ) => Promise<void>;
  /** Adds to those of the same site. Fails when they could not be saved. */
  noteJiraProjects: (site: string, codes: string[]) => Promise<void>;
  setKeepAwake: (keep: boolean) => Promise<void>;
  setLanguage: (language: SupportedLanguage) => Promise<void>;
  setShortcut: (
    id: ShortcutCommandId,
    chord: ShortcutChord,
  ) => Promise<{ ok: true } | { ok: false; reason: string }>;
  resetAllShortcuts: () => Promise<void>;
}

let api: SettingsApi = tauriSettingsApi;

/** All folders are saved as one, so each save begins with what the last left. */
let lastJiraFolder: Promise<void> = Promise.resolve();

/** What is on the disk, as those that are known could not always be saved. */
let savedJiraProjects: JiraProjects = null;

export const useSettingsStore = create<SettingsStoreState>((set, get) => ({
  shortcuts: defaultShortcutsForPlatform(detectDesktopPlatform()),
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
  jiraFolders: {},
  jiraProjects: null,
  keepAwake: true,
  language: detectSystemLanguage(),

  setApi: (next) => {
    api = next;
  },
  setShortcutRecording: (recording) => set({ shortcutRecording: recording }),

  hydrateFromBootstrap: (settings) => {
    savedJiraProjects = parseJiraProjects(settings[JIRA_PROJECTS_KEY]);
    const platform = detectDesktopPlatform();
    const saved = parseShortcutMap(
      settings[SHORTCUTS_KEY],
      defaultShortcutsForPlatform(platform),
    );
    const parsed =
      saved && platform === "macos"
        ? upgradeLegacyMacShortcuts(settings[SHORTCUTS_KEY], saved)
        : saved;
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
      jiraFolders: parseJiraFolders(settings[JIRA_FOLDERS_KEY]),
      jiraProjects: savedJiraProjects,
      keepAwake: settings[KEEP_AWAKE_KEY] !== false,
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
  noteJiraProjects: async (site, codes) => {
    const { jiraProjects: known } = get();
    const before = known?.site === site ? known.codes : [];
    const all = [...new Set([...before, ...codes])];
    const isNew = all.length > before.length;
    if (isNew) set({ jiraProjects: { site, codes: all } });
    const { jiraProjects } = get();
    if (jiraProjects === savedJiraProjects) return;
    await api.saveSetting(JIRA_PROJECTS_KEY, jiraProjects);
    savedJiraProjects = jiraProjects;
  },
  setJiraFolder: (site, project, projectId) => {
    const saved = lastJiraFolder.then(async () => {
      const jiraFolders = {
        ...get().jiraFolders,
        [folderKey(site, project)]: projectId,
      };
      await api.saveSetting(JIRA_FOLDERS_KEY, jiraFolders);
      set({ jiraFolders });
    });
    // Who has asked for it hears of a failure. The next one is saved anyway.
    lastJiraFolder = saved.catch(() => undefined);
    return saved;
  },
  setKeepAwake: async (keep) => {
    await api.saveSetting(KEEP_AWAKE_KEY, keep);
    set({ keepAwake: keep });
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
    if (id === "switchTerminal" && !isSwitchChord(chord)) {
      return {
        ok: false,
        reason: i18n.t("settings.shortcuts.messages.switchKeys"),
      };
    }
    const next: ShortcutMap = { ...get().shortcuts, [id]: chord };
    const conflict = findConflicts(next).find(({ a, b }) => a === id || b === id);
    if (conflict) {
      const other = conflict.a === id ? conflict.b : conflict.a;
      return {
        ok: false,
        reason: i18n.t("settings.shortcuts.messages.conflict", {
          command: i18n.t(`commands.${other}`),
        }),
      };
    }
    await api.saveSetting(SHORTCUTS_KEY, { ...next, version: SHORTCUTS_VERSION });
    set({ shortcuts: next });
    return { ok: true };
  },

  resetAllShortcuts: async () => {
    const next =
      detectDesktopPlatform() === "macos"
        ? resetShortcuts()
        : defaultShortcutsForPlatform(detectDesktopPlatform());
    await api.saveSetting(SHORTCUTS_KEY, { ...next, version: SHORTCUTS_VERSION });
    set({ shortcuts: next });
  },
}));
