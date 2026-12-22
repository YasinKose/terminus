import { Check, SquareTerminal } from "lucide-react";
import { useTranslation } from "react-i18next";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { findTerminal } from "@/features/notifications/findTerminal";
import { reportError } from "@/lib/errors";
import type { ProjectRecord, WorkspaceView } from "@/lib/tauri/contracts";
import { moveSession } from "./sessionActions";
import { currentSessionTitle } from "./sessionTitle";

/** The way to move a terminal without dragging. */
export function MoveSessionDialog({
  sessionId,
  projects,
  workspaces,
  onClose,
}: {
  sessionId: string | null;
  projects: ProjectRecord[];
  workspaces: WorkspaceView[];
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const found = sessionId ? findTerminal(workspaces, sessionId) : null;

  return (
    <Dialog
      open={found !== null}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{t("sessions.move.title")}</DialogTitle>
          <DialogDescription>
            {t("sessions.move.description", {
              name: found ? currentSessionTitle(found.leaf) : "",
            })}
          </DialogDescription>
        </DialogHeader>
        <div className="max-h-80 space-y-3 overflow-y-auto overscroll-contain">
          {projects.map((project) => (
            <section key={project.id} aria-label={project.displayName}>
              <h3 className="truncate px-2 pb-1 text-[11px] font-medium text-muted-foreground">
                {project.displayName}
              </h3>
              <ul>
                {workspaces
                  .filter(({ projectId }) => projectId === project.id)
                  .sort((a, b) => a.position - b.position)
                  .map((workspace) => {
                    const here = workspace.id === found?.workspace.id;
                    return (
                      <li key={workspace.id}>
                        <button
                          type="button"
                          disabled={here}
                          className="flex h-8 w-full min-w-0 items-center gap-2 rounded-md px-2 text-left text-sm outline-none transition-colors duration-150 hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset disabled:text-muted-foreground disabled:hover:bg-transparent"
                          onClick={() => {
                            if (!sessionId) return;
                            moveSession(sessionId, workspace.id).catch(
                              (error) =>
                                reportError(t("errors.changeLayout"), error),
                            );
                            onClose();
                          }}
                        >
                          {here ? (
                            <Check aria-hidden className="size-3.5 shrink-0" />
                          ) : (
                            <SquareTerminal
                              aria-hidden
                              className="size-3.5 shrink-0"
                            />
                          )}
                          <span className="min-w-0 flex-1 truncate">
                            {workspace.name}
                          </span>
                          {here ? (
                            <span className="text-[11px]">
                              {t("sessions.move.here")}
                            </span>
                          ) : null}
                        </button>
                      </li>
                    );
                  })}
              </ul>
            </section>
          ))}
        </div>
      </DialogContent>
    </Dialog>
  );
}
