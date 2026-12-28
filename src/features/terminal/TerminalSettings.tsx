import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { useSettingsStore } from "@/features/settings/settingsStore";
import { reportError } from "@/lib/errors";
import { EDITORS, listEditors, type EditorId } from "@/lib/tauri/files";
import { detectDesktopPlatform } from "@/platform/detection";
import { OPTION_AS_META } from "./optionKey";

export function TerminalSettings() {
  const { t } = useTranslation();
  const optionAsMeta = useSettingsStore((s) => s.optionAsMeta);
  const setOptionAsMeta = useSettingsStore((s) => s.setOptionAsMeta);
  const chosen = useSettingsStore((s) => s.editor);
  const setEditor = useSettingsStore((s) => s.setEditor);
  const keepAwake = useSettingsStore((s) => s.keepAwake);
  const setKeepAwake = useSettingsStore((s) => s.setKeepAwake);
  const [editors, setEditors] = useState<EditorId[]>([]);
  const platform = detectDesktopPlatform();
  const isMac = platform === "macos";

  useEffect(() => {
    let left = false;
    listEditors()
      .then((found) => {
        if (!left) setEditors(EDITORS.filter((id) => found.includes(id)));
      })
      .catch((error) => console.warn("could not list the editors", error));
    return () => {
      left = true;
    };
  }, []);

  const save = (change: Promise<void>) => {
    change.catch((error) => reportError(t("errors.savePreference"), error));
  };
  // The first one is used until the user chooses, as Rust does.
  const first = isMac ? editors[0] : "system";
  const editor = chosen && editors.includes(chosen) ? chosen : first;

  return (
    <section
      className="flex h-full min-h-0 flex-col"
      aria-labelledby="terminal-settings-title"
    >
      <h2 id="terminal-settings-title" className="text-sm font-semibold">
        {t("terminal.settings.title")}
      </h2>
      <p className="mt-1 text-xs leading-5 text-muted-foreground">
        {t("terminal.settings.description")}
      </p>
      <div className="mt-4 min-h-0 flex-1 space-y-5 overflow-auto pr-1">
        <div>
          <label
            htmlFor="terminal-editor"
            className="mb-1 block text-xs font-semibold"
          >
            {t("terminal.settings.editor.title")}
          </label>
          <p className="mb-2 text-xs leading-5 text-muted-foreground">
            {t(
              isMac
                ? "terminal.settings.editor.descriptionMac"
                : "terminal.settings.editor.description",
            )}
          </p>
          <select
            id="terminal-editor"
            value={editor ?? ""}
            disabled={editors.length === 0}
            className="h-9 w-full rounded-lg border border-input bg-surface-raised px-3 text-xs text-foreground outline-none transition-[background-color,border-color,box-shadow] duration-150 focus-visible:border-ring focus-visible:bg-surface focus-visible:shadow-field-focus"
            onChange={(event) =>
              save(setEditor(event.target.value as EditorId))
            }
          >
            {editors.map((id) => (
              <option key={id} value={id}>
                {id !== "system"
                  ? t(`terminal.settings.editor.names.${id}`)
                  : t(
                      isMac
                        ? "terminal.settings.editor.names.systemMac"
                        : "terminal.settings.editor.names.system",
                    )}
              </option>
            ))}
          </select>
        </div>
        {isMac || platform === "windows" ? (
          <label className="flex cursor-pointer items-start justify-between gap-4 rounded-xl border border-border bg-surface-sunken/45 px-3.5 py-3">
            <span className="min-w-0">
              <span className="block text-sm font-medium text-foreground">
                {t("terminal.settings.keepAwake.label")}
              </span>
              <span className="mt-1 block text-xs leading-5 text-muted-foreground">
                {t(
                  isMac
                    ? "terminal.settings.keepAwake.description"
                    : "terminal.settings.keepAwake.descriptionWindows",
                )}
              </span>
            </span>
            <input
              type="checkbox"
              checked={keepAwake}
              onChange={(event) => save(setKeepAwake(event.target.checked))}
              className="mt-0.5 size-4 shrink-0 accent-primary"
            />
          </label>
        ) : null}
        {isMac ? (
          <fieldset className="space-y-2">
            <legend className="mb-1 text-xs font-semibold">
              {t("terminal.settings.option.title")}
            </legend>
            <p className="mb-2 text-xs leading-5 text-muted-foreground">
              {t("terminal.settings.option.description")}
            </p>
            {OPTION_AS_META.map((which) => (
              <label
                key={which}
                className="flex cursor-pointer items-start justify-between gap-4 rounded-xl border border-border bg-surface-sunken/45 px-3.5 py-3"
              >
                <span className="min-w-0">
                  <span className="block text-sm font-medium text-foreground">
                    {t(`terminal.settings.option.${which}.label`)}
                  </span>
                  <span className="mt-1 block text-xs leading-5 text-muted-foreground">
                    {t(`terminal.settings.option.${which}.description`)}
                  </span>
                </span>
                <input
                  type="radio"
                  name="option-as-meta"
                  checked={optionAsMeta === which}
                  onChange={() => save(setOptionAsMeta(which))}
                  className="mt-0.5 size-4 shrink-0 accent-primary"
                />
              </label>
            ))}
          </fieldset>
        ) : null}
      </div>
    </section>
  );
}
