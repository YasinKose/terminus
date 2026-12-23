import { useTranslation } from "react-i18next";
import { useSettingsStore } from "@/features/settings/settingsStore";
import { reportError } from "@/lib/errors";

export function ClaudeSettings() {
  const { t } = useTranslation();
  const skip = useSettingsStore((s) => s.claudeSkipPermissions);
  const setSkip = useSettingsStore((s) => s.setClaudeSkipPermissions);

  return (
    <section
      className="flex h-full min-h-0 flex-col"
      aria-labelledby="claude-settings-title"
    >
      <h2 id="claude-settings-title" className="text-sm font-semibold">
        {t("claude.settings.title")}
      </h2>
      <p className="mt-1 text-xs leading-5 text-muted-foreground">
        {t("claude.settings.description")}
      </p>
      <div className="mt-4 min-h-0 flex-1 overflow-auto pr-1">
        <label className="flex cursor-pointer items-start justify-between gap-4 rounded-xl border border-border bg-surface-sunken/45 px-3.5 py-3">
          <span className="min-w-0">
            <span className="block text-sm font-medium text-foreground">
              {t("claude.settings.skipPermissions.label")}
            </span>
            <span className="mt-1 block text-xs leading-5 text-muted-foreground">
              {t("claude.settings.skipPermissions.description")}
            </span>
            <code className="mt-1.5 block font-mono text-xs break-words text-muted-foreground">
              claude --resume … --dangerously-skip-permissions
            </code>
          </span>
          <input
            type="checkbox"
            checked={skip}
            onChange={(event) => {
              setSkip(event.target.checked).catch((error) =>
                reportError(t("errors.savePreference"), error),
              );
            }}
            className="mt-0.5 size-4 shrink-0 accent-primary"
          />
        </label>
      </div>
    </section>
  );
}
