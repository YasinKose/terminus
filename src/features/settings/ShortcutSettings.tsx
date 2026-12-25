import {
  parseHotkey,
  useHotkeyRecorder,
  type Hotkey,
} from "@tanstack/react-hotkeys";
import {
  Fragment,
  useCallback,
  useEffect,
  useId,
  useState,
} from "react";
import { Button } from "@/components/ui/button";
import {
  chordKeys,
  isUnmodifiedTerminalKeystroke,
  normalizeKey,
  SHORTCUT_GROUPS,
  type ShortcutCommandId,
} from "./shortcutModel";
import { useSettingsStore } from "./settingsStore";
import { detectDesktopPlatform } from "@/platform/detection";
import { cn } from "@/lib/utils/cn";
import { useTranslation } from "react-i18next";

export function ShortcutSettings() {
  const { t } = useTranslation();
  const ids = useId();
  const platform = detectDesktopPlatform();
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

      <div className="min-h-0 flex-1 space-y-5 overflow-auto pr-1 pb-1">
        {SHORTCUT_GROUPS.map((group) => (
          <section key={group.id} aria-labelledby={`${ids}-${group.id}`}>
            <h3
              id={`${ids}-${group.id}`}
              className="mb-1.5 px-1 text-xs font-semibold text-foreground"
            >
              {t(`settings.shortcuts.groups.${group.id}`)}
            </h3>
            <ul className="divide-y divide-border/70 overflow-hidden rounded-xl border border-border bg-surface-sunken/45">
              {group.commands.map((id) => {
                const isRecording = recording === id;
                return (
                  <li
                    key={id}
                    className="flex items-center justify-between gap-4 py-2.5 pr-2 pl-3.5"
                  >
                    <div className="min-w-0">
                      <span className="block text-xs font-medium text-foreground">
                        {t(`commands.${id}`)}
                      </span>
                      <span
                        id={`${ids}-${id}`}
                        className="mt-0.5 block text-[11px] leading-4 text-pretty text-muted-foreground"
                      >
                        {t(`settings.shortcuts.does.${id}`, {
                          context: platform,
                        })}
                      </span>
                    </div>
                    <button
                      type="button"
                      aria-label={t("settings.shortcuts.changeCommand", {
                        command: t(`commands.${id}`),
                      })}
                      aria-describedby={`${ids}-${id}-keys ${ids}-${id}`}
                      className={cn(
                        "min-h-8 shrink-0 rounded-lg border px-1.5 text-[11px] outline-none transition-[background-color,border-color,color] duration-150 focus-visible:ring-2 focus-visible:ring-ring/35",
                        isRecording
                          ? "border-ring bg-primary/10 text-primary"
                          : "border-transparent hover:border-input hover:bg-accent",
                      )}
                      onClick={() => {
                        if (recorder.isRecording) {
                          recorder.cancelRecording();
                        }
                        setRecording(id);
                        setShortcutRecording(true);
                        setMessage(null);
                        recorder.startRecording();
                      }}
                    >
                      <span
                        id={`${ids}-${id}-keys`}
                        className="flex items-center gap-1"
                      >
                        {isRecording ? (
                          <span className="px-1">
                            {t("settings.shortcuts.pressKeys")}
                          </span>
                        ) : (
                          <Keys keys={chordKeys(shortcuts[id], platform)} />
                        )}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          </section>
        ))}
      </div>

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

function Keys({ keys }: { keys: string[] }) {
  const { t } = useTranslation();
  if (keys.length === 0) {
    return (
      <span className="px-1 text-muted-foreground">
        {t("settings.shortcuts.unassigned")}
      </span>
    );
  }
  return keys.map((key) => (
    <Fragment key={key}>
      <kbd className="min-w-6 rounded-md border border-border bg-surface-raised px-1.5 py-0.5 text-center font-sans text-[11px] text-foreground">
        {key}
      </kbd>{" "}
    </Fragment>
  ));
}
