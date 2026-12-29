import { useCallback, useEffect } from "react";
import type { WorkspaceView } from "@/lib/tauri/contracts";
import { parseRoot } from "@/features/panes/parseRoot";
import { createTerminalLeaf } from "@/features/panes/model";
import { collectVisibleIds } from "@/features/panes/tree";
import { PaneTree } from "@/features/panes/PaneTree";
import { usePaneDragStore } from "@/features/panes/paneDragStore";
import type { FoundTerminal } from "@/features/notifications/findTerminal";
import { previewLayout } from "@/features/terminal-finder/preview";
import { isQuiet, quietly } from "@/features/terminal/mayTakeKeyboard";
import { useIsStopped } from "@/features/terminal/stopped";
import { useTerminalStore } from "@/features/terminal/terminalStore";
import { useUiStore } from "@/features/ui/uiStore";
import { ProfileChoiceMenu } from "@/features/profiles/ProfileChoiceMenu";
import { dropSession } from "@/features/sessions/sessionActions";
import {
  activatePane,
  changeLayout,
  openWorkspace,
  toRecord,
  updateLayout,
  type LayoutChange,
} from "@/features/workspaces/layout";
import { useWorkspaceStore } from "@/features/workspaces/workspaceStore";
import { reportError } from "@/lib/errors";
import { cn } from "@/lib/utils/cn";
import { Button } from "@/components/ui/button";
import { useOverlays } from "@/components/ui/overlay-mark";
import { EyeSlashIcon } from "@/components/icons";
import { useTranslation } from "react-i18next";

/**
 * The first terminal of an empty workspace, in the project folder. `isChosen`:
 * the user asked for it, or for the workspace.
 */
function startFirstTerminal(
  workspaceId: string,
  profileId: string | null = null,
  isChosen = true,
): Promise<void> {
  return changeLayout(async () => {
    const workspace = openWorkspace(workspaceId);
    if (!workspace || workspace.rootJson) return;
    const leaf = createTerminalLeaf(crypto.randomUUID(), { profileId });
    const save = () =>
      useWorkspaceStore
        .getState()
        .saveWorkspace(toRecord(workspace, leaf, leaf.id));
    await (isChosen ? save() : quietly(save));
  });
}

export type WorkspaceAreaProps = {
  projectId: string;
  workspaces: WorkspaceView[];
  activeWorkspaceId: string | null;
  /** Shown in place of what is selected, without a change to the layout. */
  previewed?: FoundTerminal | null;
};

export function WorkspaceArea({
  projectId,
  workspaces,
  activeWorkspaceId,
  previewed = null,
}: WorkspaceAreaProps) {
  const { t } = useTranslation();
  const endDrag = usePaneDragStore((s) => s.endDrag);
  const focusedPanes = useUiStore((s) => s.focusedPanes);
  const keptEmpty = useUiStore((s) => s.keptEmpty);
  const toggleFocusedPane = useUiStore((s) => s.toggleFocusedPane);

  const closing = useUiStore((s) => s.closingWorkspaces);
  const quitting = useUiStore((s) => s.quitting);
  const isNavigating = useOverlays((s) => s.isNavigating);

  const report = useCallback(
    (change: Promise<unknown>) => {
      change.catch((error) => reportError(t("errors.changeLayout"), error));
    },
    [t],
  );

  // Looking at a terminal must not start its shell, nor those beside it.
  const hasStarted = useTerminalStore((s) =>
    Boolean(previewed && s.sessions[previewed.leaf.id]),
  );
  // A stopped one starts nothing by itself, and says more about itself.
  const isStopped = useIsStopped(previewed?.leaf.id ?? "");
  const canBeDrawn = hasStarted || isStopped;
  const notStarted = previewed !== null && !canBeDrawn;
  const drawn = workspaces.filter(
    (w) =>
      (w.initialized || (canBeDrawn && w.id === previewed?.workspace.id)) &&
      !quitting &&
      !closing.includes(w.id),
  );

  const active = workspaces.find((w) => w.id === activeWorkspaceId);
  const startsShell = Boolean(
    !quitting &&
      active?.initialized &&
      !active.rootJson &&
      !keptEmpty[active.id],
  );
  useEffect(() => {
    if (startsShell && activeWorkspaceId) {
      report(startFirstTerminal(activeWorkspaceId, null, !isQuiet()));
    }
  }, [activeWorkspaceId, report, startsShell]);

  const handleTreeChange = useCallback(
    (
      workspaceId: string,
      change: LayoutChange,
      options?: { activePaneId?: string },
    ) => {
      const ui = useUiStore.getState();
      if (options?.activePaneId && ui.focusedPanes[workspaceId]) {
        ui.setFocusedPane(workspaceId, null);
      }
      report(updateLayout(workspaceId, change, options?.activePaneId));
    },
    [report],
  );

  const handleDragCommit = useCallback(() => {
    report(dropSession(usePaneDragStore.getState().drag));
    endDrag();
  }, [endDrag, report]);

  if (drawn.length === 0 && !notStarted) {
    return (
      <div className="flex h-full items-center justify-center bg-surface-sunken p-8">
        <div className="text-center">
          <p className="text-sm font-medium text-foreground">
            {t("workspaces.area.selectTitle")}
          </p>
          <p className="mt-1 text-xs text-muted-foreground">
            {t("workspaces.area.selectDescription")}
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className="relative h-full min-h-0 w-full min-w-0 bg-background">
      {drawn.map((ws) => {
        const visible = ws.id === activeWorkspaceId && !notStarted;
        const root = parseRoot(ws.rootJson);
        const maximised = focusedPanes[ws.id] ?? null;
        const layout =
          root && previewed && visible
            ? previewLayout(root, previewed, maximised)
            : { root, activePaneId: ws.activePaneId, maximisedPaneId: maximised };

        return (
          <div
            key={ws.id}
            className={
              visible
                ? "absolute inset-1.5 flex min-h-0 flex-col"
                : "absolute inset-1.5 hidden"
            }
            aria-hidden={!visible}
            data-workspace-id={ws.id}
            data-visible={visible ? "true" : "false"}
          >
            {!root ? (
              <div className="flex h-full flex-col items-center justify-center p-6 text-center">
                <p className="text-sm font-medium text-foreground">
                  {t("workspaces.area.startTitle")}
                </p>
                <p className="mt-1 max-w-xs text-xs leading-5 text-muted-foreground">
                  {t("workspaces.area.startDescription")}
                </p>
                <div className="mt-4 flex items-center gap-px">
                  <Button
                    type="button"
                    size="sm"
                    className="not-last:rounded-r-none"
                    onClick={() => report(startFirstTerminal(ws.id))}
                  >
                    {t("commands.newTerminal")}
                  </Button>
                  <ProfileChoiceMenu
                    className="w-7 rounded-l-none bg-primary text-primary-foreground hover:bg-primary/90 hover:text-primary-foreground"
                    onChoose={(profileId) =>
                      report(startFirstTerminal(ws.id, profileId))
                    }
                  />
                </div>
              </div>
            ) : collectVisibleIds(layout.root).length === 0 ? (
              <div className="flex h-full flex-col items-center justify-center p-6 text-center">
                <EyeSlashIcon
                  aria-hidden
                  className="mb-3 size-5 text-muted-foreground"
                />
                <p className="text-sm font-medium text-foreground">
                  {t("workspaces.area.allHiddenTitle")}
                </p>
                <p className="mt-1 max-w-xs text-xs leading-5 text-muted-foreground">
                  {t("workspaces.area.allHiddenDescription")}
                </p>
              </div>
            ) : (
              <PaneTree
                root={layout.root ?? root}
                projectId={projectId}
                workspaceId={ws.id}
                activePaneId={visible ? layout.activePaneId : null}
                focusedPaneId={layout.maximisedPaneId}
                isShown={visible}
                onTreeChange={(change, options) =>
                  handleTreeChange(ws.id, change, options)
                }
                onActivatePane={(paneId) =>
                  report(activatePane(ws.id, paneId))
                }
                onToggleFocusPane={(paneId) =>
                  toggleFocusedPane(ws.id, paneId)
                }
                onDragCommit={handleDragCommit}
              />
            )}
          </div>
        );
      })}
      {notStarted ? (
        <div
          className={cn(
            "absolute inset-1.5 flex flex-col items-center justify-center p-6 text-center",
            // The list of terminals covers the middle.
            isNavigating && "justify-end pb-[14vh]",
          )}
        >
          <p className="text-sm font-medium text-foreground">
            {t("terminalFinder.notStartedTitle")}
          </p>
          <p className="mt-1 max-w-xs text-xs leading-5 text-muted-foreground">
            {t(
              isNavigating
                ? "switcher.notStartedDescription"
                : "terminalFinder.notStartedDescription",
            )}
          </p>
        </div>
      ) : null}
    </div>
  );
}
