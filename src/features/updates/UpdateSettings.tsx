import { useEffect } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { useSettingsStore } from "@/features/settings/settingsStore";
import { reportError } from "@/lib/errors";
import { useUpdateStore } from "./updateStore";

export function UpdateSettings() {
  const { t } = useTranslation();
  const automatic = useSettingsStore((s) => s.automaticUpdateCheck);
  const setAutomatic = useSettingsStore((s) => s.setAutomaticUpdateCheck);
  const { phase, update, currentVersion, error } = useUpdateStore();
  const check = useUpdateStore((s) => s.check);
  const setDialogOpen = useUpdateStore((s) => s.setDialogOpen);
  const loadCurrentVersion = useUpdateStore((s) => s.loadCurrentVersion);

  useEffect(() => {
    void loadCurrentVersion();
  }, [loadCurrentVersion]);

  const status = error
    ? t("updates.error", { message: error })
    : phase === "checking"
      ? t("updates.settings.checking")
      : update
        ? t("updates.dialog.title", { version: update.version })
        : phase === "upToDate"
          ? t("updates.settings.upToDate")
          : "";

  return (
    <section
      className="flex h-full min-h-0 flex-col"
      aria-labelledby="update-settings-title"
    >
      <h2 id="update-settings-title" className="text-sm font-semibold">
        {t("updates.settings.title")}
      </h2>
      <p className="mt-1 text-xs leading-5 text-muted-foreground">
        {t("updates.settings.description")}
      </p>
      <div className="mt-4 min-h-0 flex-1 space-y-2 overflow-auto pr-1">
        <div className="flex items-center justify-between gap-4 rounded-xl border border-border bg-surface-sunken/45 px-3.5 py-3">
          <div className="min-w-0">
            <p className="text-sm font-medium text-foreground">
              {t("updates.settings.version", { version: currentVersion ?? "…" })}
            </p>
            <p
              role="status"
              className="mt-1 text-xs leading-5 text-muted-foreground"
            >
              {status}
            </p>
          </div>
          {update ? (
            <Button size="sm" onClick={() => setDialogOpen(true)}>
              {t("updates.settings.show")}
            </Button>
          ) : (
            <Button
              size="sm"
              variant="outline"
              disabled={phase === "checking"}
              onClick={() => void check()}
            >
              {t("updates.settings.check")}
            </Button>
          )}
        </div>
        <label className="flex cursor-pointer items-start justify-between gap-4 rounded-xl border border-border bg-surface-sunken/45 px-3.5 py-3">
          <span className="min-w-0">
            <span className="block text-sm font-medium text-foreground">
              {t("updates.settings.automatic.label")}
            </span>
            <span className="mt-1 block text-xs leading-5 text-muted-foreground">
              {t("updates.settings.automatic.description")}
            </span>
          </span>
          <input
            type="checkbox"
            checked={automatic}
            onChange={(event) => {
              void setAutomatic(event.target.checked).catch((cause) =>
                reportError(t("errors.savePreference"), cause),
              );
            }}
            className="mt-0.5 size-4 shrink-0 accent-primary"
          />
        </label>
      </div>
    </section>
  );
}
