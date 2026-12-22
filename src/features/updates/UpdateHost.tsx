import { useEffect } from "react";
import { useTranslation } from "react-i18next";
import { Download, LoaderCircle } from "lucide-react";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogMedia,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { useSettingsStore } from "@/features/settings/settingsStore";
import { useTerminalStore } from "@/features/terminal/terminalStore";
import { openWebUrl } from "@/lib/tauri/links";
import { useUpdateStore } from "./updateStore";

export const RELEASES_URL =
  "https://github.com/YasinKose/terminus/releases/latest";

/** Checks once per start and shows the update dialog. */
export function UpdateHost() {
  const { t } = useTranslation();
  const automatic = useSettingsStore((s) => s.automaticUpdateCheck);
  const { phase, update, progress, error, dialogOpen } = useUpdateStore();
  const check = useUpdateStore((s) => s.check);
  const download = useUpdateStore((s) => s.download);
  const install = useUpdateStore((s) => s.install);
  const setDialogOpen = useUpdateStore((s) => s.setDialogOpen);
  const terminalCount = useTerminalStore(
    (s) =>
      Object.values(s.sessions).filter(
        ({ status }) => status === "running" || status === "starting",
      ).length,
  );

  useEffect(() => {
    if (automatic && useUpdateStore.getState().phase === "idle") void check();
  }, [automatic, check]);

  if (!update || !dialogOpen) return null;

  const { version, installable } = update;
  const busy = phase === "downloading" || phase === "installing";
  const description = !installable
    ? t("updates.dialog.manual")
    : phase === "ready"
      ? t("updates.dialog.ready", {
          terminals: t("common.terminals", { count: terminalCount }),
        })
      : phase === "installing"
        ? t("updates.dialog.installing")
        : t("updates.dialog.available");

  return (
    <AlertDialog open onOpenChange={setDialogOpen}>
      <AlertDialogContent data-testid="update-dialog">
        <AlertDialogHeader>
          <AlertDialogMedia>
            {busy ? (
              <LoaderCircle aria-hidden className="animate-spin" />
            ) : (
              <Download aria-hidden />
            )}
          </AlertDialogMedia>
          <AlertDialogTitle>
            {t("updates.dialog.title", { version })}
          </AlertDialogTitle>
          <AlertDialogDescription>{description}</AlertDialogDescription>
        </AlertDialogHeader>
        {!installable ? (
          <p className="text-xs break-all text-foreground select-text">
            {RELEASES_URL}
          </p>
        ) : null}
        {phase === "downloading" ? (
          <progress
            className="h-1.5 w-full accent-primary"
            aria-label={t("updates.dialog.downloading")}
            value={progress ?? undefined}
          />
        ) : null}
        {error ? (
          <p role="alert" className="text-xs text-destructive">
            {t("updates.error", { message: error })}
          </p>
        ) : null}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={phase === "installing"}>
            {installable
              ? t("updates.dialog.later")
              : t("common.actions.close")}
          </AlertDialogCancel>
          {!installable ? (
            <Button onClick={() => openWebUrl(RELEASES_URL)}>
              {t("updates.dialog.openPage")}
            </Button>
          ) : phase === "ready" || phase === "installing" ? (
            <Button disabled={busy} onClick={() => void install()}>
              {t("updates.dialog.install")}
            </Button>
          ) : (
            <Button disabled={busy} onClick={() => void download()}>
              {t("updates.dialog.download")}
            </Button>
          )}
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
