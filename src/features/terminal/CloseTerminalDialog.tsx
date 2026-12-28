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
import { runsClaude } from "@/features/claude/resume";
import { useAttentionStore } from "@/features/notifications/attention";
import { findTerminal } from "@/features/notifications/findTerminal";
import { useSessionMemory } from "@/features/sessions/sessionMemory";
import { useWorkspaceStore } from "@/features/workspaces/workspaceStore";
import type { CloseRequest } from "@/stores/closeRequestStore";
import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { Choice, Warning } from "./StopOrClose";
import { offersStop, useIsStopped } from "./stopped";
import { useTerminalStore } from "./terminalStore";

export type CloseTerminalDialogProps = {
  request: Extract<CloseRequest, { kind: "terminal" }>;
  onConfirm: () => void;
  onStop: () => void;
  onCancel: () => void;
};

/** Asks whether a terminal is only stopped for now, or removed for good. */
export function CloseTerminalDialog({
  request,
  onConfirm,
  onStop,
  onCancel,
}: CloseTerminalDialogProps) {
  const { t } = useTranslation();
  const { sessionId, title } = request;
  const workspaces = useWorkspaceStore((s) => s.workspaces);
  const leaf = findTerminal(workspaces, sessionId)?.leaf;
  const hasClaude = useTerminalStore((s) => runsClaude(s.sessions[sessionId]));
  const isWorking = useAttentionStore(
    (s) => s.programs[sessionId]?.state === "working",
  );
  const claude = useSessionMemory((s) => s.entries[sessionId]?.claude);
  const isEnding = useTerminalStore(
    (s) => s.sessions[sessionId]?.status === "closing",
  );
  const isStopped = useIsStopped(sessionId);
  const canStopNow =
    leaf !== undefined && !leaf.tmuxSession && !isStopped && !isEnding;
  // As in the question about a workspace: no button takes the place of another.
  const asksToStop = useMemo(() => {
    const now = useWorkspaceStore.getState().workspaces;
    const found = findTerminal(now, request.sessionId);
    return found !== null && offersStop(found.leaf);
  }, [request]);

  return (
    <AlertDialog
      open
      onOpenChange={(open) => {
        if (!open) onCancel();
      }}
    >
      <AlertDialogContent data-testid="close-terminal-dialog">
        <AlertDialogHeader>
          <AlertDialogTitle>
            {t(
              asksToStop
                ? "closeDialogs.terminal.stopOrClose"
                : "closeDialogs.terminal.title",
            )}
          </AlertDialogTitle>
          <AlertDialogDescription asChild>
            {asksToStop ? (
              <div className="w-full min-w-0 space-y-2.5">
                <p className="truncate font-medium text-foreground" translate="no">
                  {title}
                </p>
                <Choice
                  name={t("closeDialogs.terminal.stop")}
                  text={t(
                    claude
                      ? "closeDialogs.terminal.stopClaude"
                      : "closeDialogs.terminal.stopShell",
                  )}
                />
                <Choice
                  name={t("closeDialogs.terminal.closeForGood")}
                  text={t("closeDialogs.terminal.closeDescription")}
                />
                {hasClaude && isWorking ? (
                  <Warning>{t("closeDialogs.terminal.working")}</Warning>
                ) : null}
                {hasClaude && !claude ? (
                  <Warning>{t("closeDialogs.terminal.unknownClaude")}</Warning>
                ) : null}
              </div>
            ) : (
              <p>
                {t(
                  isStopped
                    ? "closeDialogs.terminal.stoppedDescription"
                    : "closeDialogs.terminal.description",
                  { name: title },
                )}
              </p>
            )}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel onClick={onCancel}>
            {t("common.actions.cancel")}
          </AlertDialogCancel>
          <AlertDialogAction
            variant="destructive"
            onClick={onConfirm}
            data-testid="close-terminal-confirm"
          >
            {t(
              asksToStop
                ? "closeDialogs.terminal.closeForGood"
                : "closeDialogs.terminal.action",
            )}
          </AlertDialogAction>
          {asksToStop ? (
            <AlertDialogAction
              disabled={!canStopNow}
              onClick={onStop}
              data-testid="stop-terminal-confirm"
            >
              {t("closeDialogs.terminal.stop")}
            </AlertDialogAction>
          ) : null}
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
