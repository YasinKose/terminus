import { useCallback, useEffect, useMemo, useRef } from "react";
import { CloseApplicationDialog } from "@/app/CloseApplicationDialog";
import { closeAskedTab } from "@/features/editor/editorActions";
import { isGivenUp, useEditorStore } from "@/features/editor/editorStore";
import { UnsavedDialog } from "@/features/editor/UnsavedDialog";
import { CloseProjectDialog } from "@/features/projects/CloseProjectDialog";
import { useSettingsStore } from "@/features/settings/settingsStore";
import { CloseTerminalDialog } from "@/features/terminal/CloseTerminalDialog";
import { CloseWorkspaceDialog } from "@/features/workspaces/CloseWorkspaceDialog";
import { reportError } from "@/lib/errors";
import { executeClose, stopTerminal } from "@/stores/executeClose";
import { textAtRisk, useCloseRequestStore } from "@/stores/closeRequestStore";
import { useTranslation } from "react-i18next";

export type CloseHostProps = {
  destroyWindow?: () => Promise<void>;
};

export function CloseHost({ destroyWindow }: CloseHostProps) {
  const { t } = useTranslation();
  const request = useCloseRequestStore((s) => s.request);
  const cancel = useCloseRequestStore((s) => s.cancel);
  const closingTab = useEditorStore((s) => s.closingTab);
  // Only when a question is made: it must not become another one in the moment
  // of the click. Should a text stay that goes with its project now,
  // `executeClose` asks about it.
  const unsaved = useMemo(
    () =>
      request ? textAtRisk(request).filter((id) => !isGivenUp(id)) : [],
    [request],
  );
  const confirmTerminalClose = useSettingsStore(
    (s) => s.confirmTerminalClose,
  );
  const confirmWorkspaceClose = useSettingsStore(
    (s) => s.confirmWorkspaceClose,
  );
  const setConfirmWorkspaceClose = useSettingsStore(
    (s) => s.setConfirmWorkspaceClose,
  );
  const executingRequestRef = useRef<typeof request>(null);

  const runClose = useCallback(
    (current: NonNullable<typeof request>) => {
      void executeClose(current, { destroyWindow }).catch((error) => {
        reportError(t("errors.closeRequestedItem"), error);
      });
    },
    [destroyWindow, t],
  );

  const handleConfirm = useCallback(
    (dontAskAgain = false) => {
      const current = useCloseRequestStore.getState().request;
      if (!current) return;
      if (dontAskAgain !== true) {
        runClose(current);
        return;
      }

      void (async () => {
        try {
          if (current.kind === "workspace") {
            await setConfirmWorkspaceClose(false);
          }
        } catch (error) {
          reportError(t("errors.updateClosePreference"), error);
        }
        runClose(current);
      })();
    },
    [runClose, setConfirmWorkspaceClose, t],
  );

  /** Asks the next thing, or once more about text that was changed since. */
  const handleSettled = useCallback((discarded: string[]) => {
    const { request: current, requestClose } = useCloseRequestStore.getState();
    if (current?.kind !== "project" && current?.kind !== "application") return;
    requestClose({
      ...current,
      discarded: [...(current.discarded ?? []), ...discarded],
    });
  }, []);

  const handleStop = useCallback(() => {
    const { request: current, clear } = useCloseRequestStore.getState();
    if (current?.kind !== "terminal") return;
    clear();
    stopTerminal(current.sessionId).catch((error) => {
      reportError(t("errors.stopTerminal"), error);
    });
  }, [t]);

  const bypassConfirmation =
    request?.kind === "terminal"
      ? !confirmTerminalClose && !request.stops
      : request?.kind === "workspace"
        ? !confirmWorkspaceClose && !request.changed
        : false;

  useEffect(() => {
    if (!request) {
      executingRequestRef.current = null;
      return;
    }
    if (!bypassConfirmation || executingRequestRef.current === request) {
      return;
    }
    executingRequestRef.current = request;
    runClose(request);
    // As after a dialog: a request that stays is a question that is open.
    cancel();
  }, [bypassConfirmation, cancel, request, runClose]);

  if (closingTab) {
    return (
      <UnsavedDialog
        key={closingTab}
        tabIds={[closingTab]}
        onSettled={closeAskedTab}
        onCancel={() => useEditorStore.setState({ closingTab: null })}
      />
    );
  }
  if (!request || bypassConfirmation) return null;
  if (unsaved.length > 0) {
    return (
      <UnsavedDialog
        // An answer that is still on its way must not count for another one.
        key={[request.kind, ...unsaved].join(" ")}
        tabIds={unsaved}
        onSettled={handleSettled}
        onCancel={cancel}
      />
    );
  }

  switch (request.kind) {
    case "terminal":
      return (
        <CloseTerminalDialog
          request={request}
          onConfirm={() => handleConfirm()}
          onStop={handleStop}
          onCancel={cancel}
        />
      );
    case "workspace":
      return (
        <CloseWorkspaceDialog
          request={request}
          onConfirm={handleConfirm}
          onCancel={cancel}
        />
      );
    case "project":
      return (
        <CloseProjectDialog
          request={request}
          onConfirm={handleConfirm}
          onCancel={cancel}
        />
      );
    case "application":
      return (
        <CloseApplicationDialog
          request={request}
          onConfirm={handleConfirm}
          onCancel={cancel}
        />
      );
  }
}
