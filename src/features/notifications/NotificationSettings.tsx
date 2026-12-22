import { useTranslation } from "react-i18next";
import {
  NOTIFICATION_MODES,
  useSettingsStore,
} from "@/features/settings/settingsStore";
import { reportError } from "@/lib/errors";

const ROW =
  "flex cursor-pointer items-start justify-between gap-4 rounded-xl border border-border bg-surface-sunken/45 px-3.5 py-3";

function RowText({ label, description }: { label: string; description: string }) {
  return (
    <span className="min-w-0">
      <span className="block text-sm font-medium text-foreground">{label}</span>
      <span className="mt-1 block text-xs leading-5 text-muted-foreground">
        {description}
      </span>
    </span>
  );
}

export function NotificationSettings() {
  const { t } = useTranslation();
  const mode = useSettingsStore((s) => s.notificationMode);
  const setMode = useSettingsStore((s) => s.setNotificationMode);
  const blocked = useSettingsStore((s) => s.notifyBlocked);
  const setBlocked = useSettingsStore((s) => s.setNotifyBlocked);
  const finished = useSettingsStore((s) => s.notifyFinished);
  const setFinished = useSettingsStore((s) => s.setNotifyFinished);

  const save = (change: Promise<void>) => {
    change.catch((error) => reportError(t("errors.savePreference"), error));
  };
  const events = [
    { id: "blocked", checked: blocked, set: setBlocked },
    { id: "finished", checked: finished, set: setFinished },
  ] as const;

  return (
    <section
      className="flex h-full min-h-0 flex-col"
      aria-labelledby="notification-settings-title"
    >
      <h2 id="notification-settings-title" className="text-sm font-semibold">
        {t("notifications.settings.title")}
      </h2>
      <p className="mt-1 text-xs leading-5 text-muted-foreground">
        {t("notifications.settings.description")}
      </p>
      <div className="mt-4 min-h-0 flex-1 space-y-5 overflow-auto pr-1">
        <fieldset className="space-y-2">
          <legend className="mb-2 text-xs font-semibold">
            {t("notifications.settings.mode.title")}
          </legend>
          {NOTIFICATION_MODES.map((option) => (
            <label key={option} className={ROW}>
              <RowText
                label={t(`notifications.settings.mode.${option}.label`)}
                description={t(
                  `notifications.settings.mode.${option}.description`,
                )}
              />
              <input
                type="radio"
                name="notification-mode"
                checked={mode === option}
                onChange={() => save(setMode(option))}
                className="mt-0.5 size-4 shrink-0 accent-primary"
              />
            </label>
          ))}
        </fieldset>
        <fieldset
          className="space-y-2 disabled:opacity-50"
          disabled={mode === "off"}
        >
          <legend className="mb-2 text-xs font-semibold">
            {t("notifications.settings.events.title")}
          </legend>
          {events.map(({ id, checked, set }) => (
            <label key={id} className={ROW}>
              <RowText
                label={t(`notifications.settings.events.${id}.label`)}
                description={t(
                  `notifications.settings.events.${id}.description`,
                )}
              />
              <input
                type="checkbox"
                checked={checked}
                onChange={(event) => save(set(event.target.checked))}
                className="mt-0.5 size-4 shrink-0 accent-primary"
              />
            </label>
          ))}
        </fieldset>
        <p className="text-xs leading-5 text-muted-foreground">
          {t("notifications.settings.permission")}
        </p>
      </div>
    </section>
  );
}
