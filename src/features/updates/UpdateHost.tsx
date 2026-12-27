import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { isGivenUp, unsavedTabs } from "@/features/editor/editorStore";
import { UnsavedDialog } from "@/features/editor/UnsavedDialog";
import { useSettingsStore } from "@/features/settings/settingsStore";
import {
  runningTerminals,
  useTerminalStore,
} from "@/features/terminal/terminalStore";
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
    (s) => runningTerminals(s.sessions).length,
  );

  /** Files that are asked about, and those whose text the user gave up. */
  const [question, setQuestion] = useState<{
    tabIds: string[];
    discarded: string[];
  } | null>(null);

  const installWithout = async (discarded: string[]) => {
    const ask = (tabIds: string[]) =>
      setQuestion(tabIds.length > 0 ? { tabIds, discarded } : null);
    const unsaved = unsavedTabs().filter(
      (id) => !discarded.includes(id) && !isGivenUp(id),
    );
    ask(unsaved);
    if (unsaved.length === 0) ask(await install(discarded));
  };

  useEffect(() => {
    if (automatic && useUpdateStore.getState().phase === "idle") void check();
  }, [automatic, check]);

  if (!update || !dialogOpen) return null;
  if (question) {
    return (
      <UnsavedDialog
        key={question.tabIds.join(" ")}
        tabIds={question.tabIds}
        onSettled={(more) =>
          void installWithout([...question.discarded, ...more])
        }
        onCancel={() => setQuestion(null)}
      />
    );
  }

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
        {busy ? (
          <progress
            className="h-1.5 w-full accent-primary"
            aria-label={t(`updates.dialog.${phase}`)}
            value={phase === "downloading" ? (progress ?? undefined) : undefined}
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
            <Button disabled={busy} onClick={() => void installWithout([])}>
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
