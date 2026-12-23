import {
  parseHotkey,
  useHotkeyRecorder,
  type Hotkey,
} from "@tanstack/react-hotkeys";
import { useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  formatChord,
  isUnmodifiedTerminalKeystroke,
  normalizeKey,
  SHORTCUT_COMMANDS,
  type ShortcutCommandId,
} from "./shortcutModel";
import { useSettingsStore } from "./settingsStore";
import {
  detectDesktopPlatform,
} from "@/platform/detection";
import { useTranslation } from "react-i18next";

export function ShortcutSettings() {
  const { t } = useTranslation();
  const shortcuts = useSettingsStore((s) => s.shortcuts);
  const setShortcut = useSettingsStore((s) => s.setShortcut);
  const resetAllShortcuts = useSettingsStore((s) => s.resetAllShortcuts);
  const setShortcutRecording = useSettingsStore(
    (s) => s.setShortcutRecording,
  );
  const [recording, setRecording] = useState<ShortcutCommandId | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  const finishRecording = useCallback(() => {
    setRecording(null);
    setShortcutRecording(false);
  }, [setShortcutRecording]);

  const recorder = useHotkeyRecorder({
    ignoreInputs: false,
    onCancel: finishRecording,
    onRecord: (hotkey: Hotkey) => {
      const id = recording;
      finishRecording();
      if (!id || !hotkey) {
        setMessage(t("settings.shortcuts.messages.empty"));
        return;
      }

      const platform = detectDesktopPlatform();
      const parsed = parseHotkey(
        hotkey,
        platform === "macos"
          ? "mac"
          : platform === "windows"
            ? "windows"
            : "linux",
      );
      const chord = {
        key: normalizeKey(parsed.key),
        meta: parsed.meta,
        ctrl: parsed.ctrl,
        alt: parsed.alt,
        shift: parsed.shift,
      };
      if (isUnmodifiedTerminalKeystroke(chord)) {
        setMessage(t("settings.shortcuts.messages.unmodified"));
        return;
      }

      void setShortcut(id, chord).then((result) => {
        if (!result.ok) {
          setMessage(result.reason);
        } else {
          setMessage(null);
        }
      });
    },
  });

  useEffect(() => {
    return () => setShortcutRecording(false);
  }, [setShortcutRecording]);

  return (
    <div className="flex h-full min-h-0 flex-col gap-4">
      <div className="flex items-center justify-between gap-2">
        <div>
          <h2 className="text-sm font-semibold">
            {t("settings.shortcuts.title")}
          </h2>
          <p className="mt-1 text-xs text-muted-foreground">
            {t("settings.shortcuts.description")}
          </p>
        </div>
        <Button
          type="button"
          size="sm"
          variant="outline"
          onClick={() => {
            void resetAllShortcuts().then(() => setMessage(null));
          }}
        >
          {t("settings.shortcuts.resetDefaults")}
        </Button>
      </div>

      <ul className="min-h-0 flex-1 space-y-1.5 overflow-auto pr-1">
        {SHORTCUT_COMMANDS.map((cmd) => (
          <li
            key={cmd.id}
            className="flex min-h-12 items-center justify-between gap-4 rounded-xl border border-border bg-surface-sunken/45 px-3 py-2"
          >
            <span className="min-w-0 truncate text-xs font-medium">
              {t(`commands.${cmd.id}`)}
            </span>
            <button
              type="button"
              aria-label={t("settings.shortcuts.changeCommand", {
                command: t(`commands.${cmd.id}`),
              })}
              className={`min-w-24 rounded-lg border px-2.5 py-1.5 font-mono text-[11px] tabular-nums outline-none transition-[background-color,border-color,color,box-shadow] duration-150 focus-visible:ring-2 focus-visible:ring-ring/35 ${
                recording === cmd.id
                  ? "border-ring bg-primary/10 text-primary shadow-[0_0_0_1px_color-mix(in_oklab,var(--ring)_15%,transparent)]"
                  : "border-input bg-surface-raised text-foreground hover:border-muted-foreground/50 hover:bg-accent"
              }`}
              onClick={() => {
                if (recorder.isRecording) {
                  recorder.cancelRecording();
                }
                setRecording(cmd.id);
                setShortcutRecording(true);
                setMessage(null);
                recorder.startRecording();
              }}
            >
              {recording === cmd.id
                ? t("settings.shortcuts.pressKeys")
                : formatChord(shortcuts[cmd.id], detectDesktopPlatform())}
            </button>
          </li>
        ))}
      </ul>

      {message && (
        <p
          className="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive"
          role="alert"
        >
          {message}
        </p>
      )}
    </div>
  );
}
