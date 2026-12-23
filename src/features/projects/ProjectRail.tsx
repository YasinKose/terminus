import { BellIcon, PlusIcon } from "@/components/icons";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { useAttentionStore } from "@/features/notifications/attention";
import { countWaiting } from "@/features/notifications/findTerminal";
import { usePaneDragStore } from "@/features/panes/paneDragStore";
import type { ProjectRecord, WorkspaceView } from "@/lib/tauri/contracts";
import { cn } from "@/lib/utils/cn";
import { ProjectContextMenu } from "./ProjectContextMenu";
import { lastWorkspaceOf, projectColor, projectInitials } from "./projectIcon";
import { WaitingBadge } from "./WaitingBadge";

const ITEM =
  "relative inline-flex size-9 items-center justify-center rounded-xl outline-none transition-[background-color,box-shadow,color] duration-150 focus-visible:ring-2 focus-visible:ring-ring";

export type ProjectRailProps = {
  projects: ProjectRecord[];
  workspaces: WorkspaceView[];
  activeProjectId: string | null;
  waitingSelected: boolean;
  onSelectWaiting: () => void;
  onSelectProject: (projectId: string) => void;
  onOpenProject: () => void;
  onRenameProject: (project: ProjectRecord) => void;
  onCloseProject: (projectId: string) => void;
};

/** Who waits for the user, then every project. Always there. */
export function ProjectRail({
  projects,
  workspaces,
  activeProjectId,
  waitingSelected,
  onSelectWaiting,
  onSelectProject,
  onOpenProject,
  onRenameProject,
  onCloseProject,
}: ProjectRailProps) {
  const { t } = useTranslation();
  const waiting = useAttentionStore((s) => s.waiting);
  const dropId = usePaneDragStore((s) =>
    s.drag.status === "dragging" && s.drag.over?.kind === "workspace"
      ? s.drag.over.workspaceId
      : null,
  );
  const countIn = (projectId?: string) =>
    workspaces.reduce(
      (sum, workspace) =>
        !projectId || workspace.projectId === projectId
          ? sum + countWaiting(workspace.rootJson, waiting)
          : sum,
      0,
    );
  const total = countIn();
  const withCount = (label: string, count: number) =>
    count > 0
      ? `${label}, ${t("notifications.waitingCount", { count })}`
      : label;

  return (
    <nav
      aria-label={t("projects.title")}
      className="flex w-13 shrink-0 flex-col items-center border-r border-border/70 bg-surface-sunken py-2"
    >
      <WithTooltip label={t("sessions.waiting.title")}>
        <button
          type="button"
          data-testid="rail-waiting"
          aria-current={waitingSelected ? "true" : undefined}
          aria-label={withCount(t("sessions.waiting.title"), total)}
          className={cn(
            ITEM,
            waitingSelected
              ? "bg-accent text-foreground"
              : "text-muted-foreground hover:bg-accent/60 hover:text-foreground",
          )}
          onClick={onSelectWaiting}
        >
          <BellIcon aria-hidden className="size-4.5" />
          <WaitingBadge
            testId="rail-waiting-count"
            count={total}
            className="absolute -top-1 -right-1"
          />
        </button>
      </WithTooltip>
      <span aria-live="polite" className="sr-only">
        {total > 0 ? t("notifications.waitingCount", { count: total }) : ""}
      </span>
      <div aria-hidden className="my-2 h-px w-6 shrink-0 bg-border" />

      <ul className="flex min-h-0 w-full flex-1 flex-col items-center gap-2 overflow-y-auto overscroll-contain py-1 [scrollbar-width:none]">
        {projects.map((project) => {
          const selected = !waitingSelected && project.id === activeProjectId;
          const color = projectColor(project);
          const target = lastWorkspaceOf(project, workspaces);
          return (
            <li key={project.id}>
              <WithTooltip label={project.displayName}>
                {/* The menu needs an element of its own beside the tooltip. */}
                <span className="inline-flex">
                  <ProjectContextMenu
                    onRename={() => onRenameProject(project)}
                    onClose={() => onCloseProject(project.id)}
                  >
                    <button
                      type="button"
                      data-testid={`project-row-${project.id}`}
                      data-workspace-drop-id={target ?? undefined}
                      aria-current={selected ? "true" : undefined}
                      aria-label={withCount(
                        project.displayName,
                        countIn(project.id),
                      )}
                      className={cn(
                        ITEM,
                        "text-[11px] font-semibold tracking-wide",
                        selected || project.id === activeProjectId
                          ? "ring-1 ring-foreground/45 ring-offset-2 ring-offset-surface-sunken"
                          : "hover:ring-1 hover:ring-border",
                        dropId !== null &&
                          dropId === target &&
                          "ring-2 ring-primary",
                      )}
                      style={{
                        backgroundColor: `color-mix(in oklab, ${color} 22%, var(--surface-sunken))`,
                        color: `color-mix(in oklab, ${color} 60%, var(--foreground))`,
                      }}
                      onClick={() => onSelectProject(project.id)}
                    >
                      <span aria-hidden translate="no">
                        {projectInitials(project.displayName)}
                      </span>
                      <WaitingBadge
                        testId={`project-waiting-${project.id}`}
                        count={countIn(project.id)}
                        className="absolute -top-1 -right-1"
                      />
                    </button>
                  </ProjectContextMenu>
                </span>
              </WithTooltip>
            </li>
          );
        })}
        <li>
          <WithTooltip label={t("projects.open")}>
            <button
              type="button"
              aria-label={t("projects.open")}
              className={cn(
                ITEM,
                "border border-dashed border-border text-muted-foreground hover:bg-accent/60 hover:text-foreground",
              )}
              onClick={onOpenProject}
            >
              <PlusIcon aria-hidden className="size-4" />
            </button>
          </WithTooltip>
        </li>
      </ul>
    </nav>
  );
}

function WithTooltip({
  label,
  children,
}: {
  label: string;
  children: ReactNode;
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>{children}</TooltipTrigger>
      <TooltipContent side="right" sideOffset={8}>
        {label}
      </TooltipContent>
    </Tooltip>
  );
}
