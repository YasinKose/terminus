import { useRecoveryStore } from "@/features/settings/recoveryStore";
import type { BootstrapState } from "@/lib/tauri/contracts";
import { Button } from "@/components/ui/button";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { useTranslation } from "react-i18next";

export type RecoveryScreenProps = {
  onReady: (state: BootstrapState) => void | Promise<void>;
};

export function RecoveryScreen({ onReady }: RecoveryScreenProps) {
  const { t } = useTranslation();
  const status = useRecoveryStore((s) => s.status);
  const busy = useRecoveryStore((s) => s.busy);
  const lastMessage = useRecoveryStore((s) => s.lastMessage);
  const forceConfirmOpen = useRecoveryStore((s) => s.forceConfirmOpen);
  const setForceConfirmOpen = useRecoveryStore((s) => s.setForceConfirmOpen);
  const completeHydration = useRecoveryStore((s) => s.completeHydration);
  const reportHydrationFailure = useRecoveryStore(
    (s) => s.reportHydrationFailure,
  );
  const retry = useRecoveryStore((s) => s.retry);
  const backup = useRecoveryStore((s) => s.backup);
  const reset = useRecoveryStore((s) => s.reset);
  const reveal = useRecoveryStore((s) => s.reveal);
  const canReset = useRecoveryStore((s) => s.canReset);

  if (status.kind !== "recoveryRequired") {
    return null;
  }

  const hydrateReadyState = async (state: BootstrapState) => {
    try {
      await onReady(state);
      completeHydration();
    } catch (error) {
      reportHydrationFailure(error);
    }
  };

  const handleRetry = async () => {
    const state = await retry();
    if (state) await hydrateReadyState(state);
  };

  const handleBackup = async () => {
    try {
      await backup();
    } catch {
      // message stored in store
    }
  };

  const handleReset = async () => {
    if (!canReset()) {
      setForceConfirmOpen(true);
      return;
    }
    const state = await reset(false);
    if (state) await hydrateReadyState(state);
  };

  const handleForceReset = async () => {
    const state = await reset(true);
    if (state) await hydrateReadyState(state);
  };

  return (
    <main className="flex h-full min-h-0 flex-col items-center justify-center bg-background p-8 text-foreground">
      <div className="w-full max-w-xl rounded-2xl border border-border/90 bg-surface p-6 shadow-panel sm:p-8">
        <h1 className="text-xl font-semibold tracking-[-0.025em] text-pretty">
          {t("settings.recovery.title")}
        </h1>
        <p className="mt-2 max-w-lg text-sm leading-6 text-muted-foreground text-pretty">
          {t("settings.recovery.description")}
        </p>
        <div className="mt-5 rounded-xl border border-destructive/20 bg-destructive/7 p-4 text-left text-sm">
          <p className="font-medium text-destructive">
            {t("settings.recovery.databaseError")}
          </p>
          <p className="mt-2 break-words leading-5 text-muted-foreground">
            {status.error}
          </p>
          {status.databasePath ? (
            <p className="mt-3 break-all rounded-lg bg-surface-sunken px-3 py-2 font-mono text-[10px] leading-4 text-muted-foreground">
              {status.databasePath}
            </p>
          ) : null}
          <p className="mt-3 flex items-center gap-2 text-xs text-muted-foreground">
            <span
              className={
                status.backupAvailable
                  ? "size-1.5 rounded-full bg-primary"
                  : "size-1.5 rounded-full bg-muted-foreground/60"
              }
              aria-hidden
            />
            {status.backupAvailable
              ? t("settings.recovery.backupAvailable")
              : t("settings.recovery.backupUnavailable")}
          </p>
        </div>
        {lastMessage ? (
          <p
            className="mt-3 text-xs text-muted-foreground"
            aria-live="polite"
          >
            {lastMessage}
          </p>
        ) : null}

        <div className="mt-6 flex flex-wrap items-center gap-2 border-t border-border/80 pt-5">
          <Button
            type="button"
            disabled={busy}
            onClick={() => {
              void handleRetry();
            }}
          >
            {t("common.actions.retry")}
          </Button>
          <Button
            type="button"
            variant="secondary"
            disabled={busy}
            onClick={() => {
              void handleBackup();
            }}
          >
            {t("settings.recovery.createBackup")}
          </Button>
          <Button
            type="button"
            variant="secondary"
            disabled={busy}
            onClick={() => {
              void reveal().catch(() => undefined);
            }}
          >
            {t("settings.recovery.reveal")}
          </Button>
          <Button
            type="button"
            variant="ghost"
            className="ml-auto text-destructive hover:bg-destructive/10 hover:text-destructive"
            disabled={busy}
            onClick={() => {
              void handleReset();
            }}
            title={
              canReset()
                ? t("settings.recovery.resetAfterBackup")
                : t("settings.recovery.resetWithoutBackupHint")
            }
          >
            {canReset()
              ? t("settings.recovery.resetDatabase")
              : t("settings.recovery.resetWithoutBackup")}
          </Button>
        </div>
      </div>

      <AlertDialog open={forceConfirmOpen} onOpenChange={setForceConfirmOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {t("settings.recovery.forceTitle")}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {t("settings.recovery.forceDescription")}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy}>
              {t("common.actions.cancel")}
            </AlertDialogCancel>
            <AlertDialogAction
              disabled={busy}
              onClick={(e) => {
                e.preventDefault();
                void handleForceReset();
              }}
            >
              {t("settings.recovery.forceReset")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </main>
  );
}
