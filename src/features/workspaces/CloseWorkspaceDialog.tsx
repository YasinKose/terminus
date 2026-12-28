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
import { parseRoot } from "@/features/panes/parseRoot";
import { collectTerminals } from "@/features/panes/tree";
import { useSessionMemory } from "@/features/sessions/sessionMemory";
import { Choice, Warning } from "@/features/terminal/StopOrClose";
import { canStop, isStopped } from "@/features/terminal/stopped";
import { useTerminalStore } from "@/features/terminal/terminalStore";
import type { CloseRequest } from "@/stores/closeRequestStore";
import { useTranslation } from "react-i18next";
import { useWorkspaceStore } from "./workspaceStore";

export type CloseWorkspaceDialogProps = {
  request: Extract<CloseRequest, { kind: "workspace" }>;
  onConfirm: () => void;
  onStop: () => void;
  onCancel: () => void;
};

/** Asks whether all terminals are only stopped for now, or all is removed. */
export function CloseWorkspaceDialog({
  request,
  onConfirm,
  onStop,
  onCancel,
}: CloseWorkspaceDialogProps) {
  const { t } = useTranslation();
  const { workspaceId, name, terminalIds } = request;
  const rootJson = useWorkspaceStore(
    (s) => s.workspaces.find(({ id }) => id === workspaceId)?.rootJson,
  );
  // Whether something can be stopped follows from these two.
  const sessions = useTerminalStore((s) => s.sessions);
  const memories = useSessionMemory((s) => s.entries);
  const programs = useAttentionStore((s) => s.programs);

  const leaves = collectTerminals(parseRoot(rootJson)).filter(({ id }) =>
    terminalIds.includes(id),
  );
  const toStop = leaves.filter(
    (leaf) => canStop(leaf) && sessions[leaf.id]?.status !== "closing",
  );
  const withClaude = toStop.filter(({ id }) => runsClaude(sessions[id]));
  const working = withClaude.filter(
    ({ id }) => programs[id]?.state === "working",
  ).length;
  const unknown = withClaude.filter(({ id }) => !memories[id]?.claude).length;
  const inTmux = leaves.filter(({ tmuxSession }) => tmuxSession).length;
  const offersStop = toStop.length > 0;
  const isAllStopped =
    leaves.length > 0 && leaves.every(({ id }) => isStopped(id));

  return (
    <AlertDialog
      open
      onOpenChange={(open) => {
        if (!open) onCancel();
      }}
    >
      <AlertDialogContent data-testid="close-workspace-dialog">
        <AlertDialogHeader>
          <AlertDialogTitle>
            {t(
              offersStop
                ? "closeDialogs.terminal.stopOrClose"
                : "closeDialogs.workspace.title",
            )}
          </AlertDialogTitle>
          <AlertDialogDescription asChild>
            {offersStop ? (
              <div className="w-full min-w-0 space-y-2.5">
                <p className="flex min-w-0 gap-1.5 font-medium text-foreground">
                  <span className="truncate" translate="no">
                    {name}
                  </span>
                  <span className="shrink-0 font-normal text-muted-foreground">
                    {t("workspaces.terminalCount", { count: leaves.length })}
                  </span>
                </p>
                <Choice
                  name={t("closeDialogs.workspace.stop")}
                  text={t(
                    toStop.some(({ id }) => memories[id]?.claude)
                      ? "closeDialogs.workspace.stopClaude"
                      : "closeDialogs.workspace.stopShell",
                  )}
                />
                <Choice
                  name={t("closeDialogs.terminal.closeForGood")}
                  text={t("closeDialogs.workspace.closeDescription")}
                />
                {working > 0 ? (
                  <Warning>
                    {t("closeDialogs.workspace.working", { count: working })}
                  </Warning>
                ) : null}
                {unknown > 0 ? (
                  <Warning>
                    {t("closeDialogs.workspace.unknownClaude", {
                      count: unknown,
                    })}
                  </Warning>
                ) : null}
                {inTmux > 0 ? (
                  <p>{t("closeDialogs.workspace.tmux", { count: inTmux })}</p>
                ) : null}
              </div>
            ) : (
              <p>
                {isAllStopped
                  ? t("closeDialogs.workspace.stoppedDescription", {
                      name,
                      count: leaves.length,
                    })
                  : t("closeDialogs.workspace.description", {
                      name,
                      terminals: t("common.terminals", {
                        count: terminalIds.length,
                      }),
                    })}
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
            onClick={() => onConfirm()}
            data-testid="close-workspace-confirm"
          >
            {t(
              offersStop
                ? "closeDialogs.terminal.closeForGood"
                : "closeDialogs.workspace.action",
            )}
          </AlertDialogAction>
          {offersStop ? (
            <AlertDialogAction
              onClick={onStop}
              data-testid="stop-workspace-confirm"
            >
              {t("closeDialogs.workspace.stop")}
            </AlertDialogAction>
          ) : null}
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
