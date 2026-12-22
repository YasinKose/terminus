import { Plus } from "lucide-react";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { useTranslation } from "react-i18next";
import { RenameDialog } from "@/components/RenameDialog";
import { ImportClaudeButton } from "@/features/claude/ImportClaudeButton";
import { MoveSessionDialog } from "@/features/sessions/MoveSessionDialog";
import {
  addTerminal,
  renameSession,
  showSession,
} from "@/features/sessions/sessionActions";
import { WaitingList } from "@/features/sessions/WaitingList";
import { WorkspaceSection } from "@/features/sessions/WorkspaceSection";
import { useUiStore } from "@/features/ui/uiStore";
import { reportError } from "@/lib/errors";
import type { ProjectRecord, WorkspaceView } from "@/lib/tauri/contracts";
import { ProjectRail } from "./ProjectRail";

const MIN_WIDTH = 220;
const MAX_WIDTH = 360;

export type ProjectSidebarProps = {
  projects: ProjectRecord[];
  workspaces: WorkspaceView[];
  activeProjectId: string | null;
  activeWorkspaceId: string | null;
  /** Hides the list; the project icons stay. */
  collapsed: boolean;
  width: number;
  onWidthChange: (width: number) => void;
  onOpenProject: () => void;
  onSelectProject: (projectId: string) => void;
  onCloseProject: (projectId: string) => void;
  onRenameProject: (projectId: string, name: string) => void;
  onSelectWorkspace: (projectId: string, workspaceId: string) => void;
  onCreateWorkspace: (projectId: string) => void;
  onCloseWorkspace: (workspaceId: string) => void;
  onRenameWorkspace: (workspaceId: string, name: string) => void;
  onMoveWorkspace: (workspaceId: string, direction: -1 | 1) => void;
};

type Renaming = {
  kind: "project" | "workspace" | "session";
  id: string;
  name: string;
};

export function ProjectSidebar({
  projects,
  workspaces,
  activeProjectId,
  activeWorkspaceId,
  collapsed,
  width,
  onWidthChange,
  onOpenProject,
  onSelectProject,
  onCloseProject,
  onRenameProject,
  onSelectWorkspace,
  onCreateWorkspace,
  onCloseWorkspace,
  onRenameWorkspace,
  onMoveWorkspace,
}: ProjectSidebarProps) {
  const { t } = useTranslation();
  const view = useUiStore((s) => s.sidebarView);
  const setView = useUiStore((s) => s.setSidebarView);
  const toggleWaiting = useUiStore((s) => s.toggleWaiting);
  const [renaming, setRenaming] = useState<Renaming | null>(null);
  const [moving, setMoving] = useState<string | null>(null);

  const waitingSelected = view === "waiting" && !collapsed;
  const project = projects.find(({ id }) => id === activeProjectId);
  const own = workspaces
    .filter(({ projectId }) => projectId === activeProjectId)
    .sort((a, b) => a.position - b.position);

  const startRename = useCallback(
    (id: string, name: string) => setRenaming({ kind: "session", id, name }),
    [],
  );
  const submitRename = ({ kind, id }: Renaming, name: string) => {
    if (kind === "project") onRenameProject(id, name);
    else if (kind === "workspace") onRenameWorkspace(id, name);
    else {
      renameSession(id, name).catch((error) =>
        reportError(t("errors.changeLayout"), error),
      );
    }
  };
  const addAndShow = async (workspaceId: string) => {
    const sessionId = await addTerminal(workspaceId);
    if (sessionId) await showSession(sessionId);
  };

  return (
    <>
      <ProjectRail
        projects={projects}
        workspaces={workspaces}
        activeProjectId={activeProjectId}
        waitingSelected={waitingSelected}
        onSelectWaiting={toggleWaiting}
        onSelectProject={(id) => {
          setView("project");
          if (id !== activeProjectId) onSelectProject(id);
        }}
        onOpenProject={onOpenProject}
        onRenameProject={({ id, displayName }) =>
          setRenaming({ kind: "project", id, name: displayName })
        }
        onCloseProject={onCloseProject}
      />

      {collapsed ? null : (
        <aside
          className="relative flex shrink-0 flex-col border-r border-border/90 bg-chrome"
          aria-label={t("sessions.listLabel")}
          style={{ width }}
        >
          <div className="flex h-11 shrink-0 items-center gap-1 border-b border-border/80 pr-2 pl-3">
            <h2
              className="min-w-0 flex-1 truncate text-xs font-semibold text-foreground"
              title={view === "project" ? project?.canonicalPath : undefined}
            >
              {view === "waiting"
                ? t("sessions.waiting.title")
                : (project?.displayName ?? t("app.shell.chooseProject"))}
            </h2>
            {view === "project" && project ? (
              <button
                type="button"
                aria-label={t("workspaces.newInProject", {
                  name: project.displayName,
                })}
                title={t("workspaces.new")}
                className="inline-flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground outline-none transition-colors duration-150 hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
                onClick={() => onCreateWorkspace(project.id)}
              >
                <Plus aria-hidden className="size-4" />
              </button>
            ) : null}
          </div>

          <div
            className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-1.5"
            onKeyDown={moveFocus}
          >
            {view === "waiting" ? (
              <WaitingList
                projects={projects}
                workspaces={workspaces}
                onMove={setMoving}
                onRename={startRename}
              />
            ) : (
              <ul className="space-y-2">
                {own.map((workspace, index) => (
                  <WorkspaceSection
                    key={workspace.id}
                    workspace={workspace}
                    active={workspace.id === activeWorkspaceId}
                    isFirst={index === 0}
                    isLast={index === own.length - 1}
                    onSelect={() =>
                      onSelectWorkspace(workspace.projectId, workspace.id)
                    }
                    onAddTerminal={() => {
                      addAndShow(workspace.id).catch((error) =>
                        reportError(t("errors.changeLayout"), error),
                      );
                    }}
                    onRenameWorkspace={() =>
                      setRenaming({
                        kind: "workspace",
                        id: workspace.id,
                        name: workspace.name,
                      })
                    }
                    onMoveWorkspace={(direction) =>
                      onMoveWorkspace(workspace.id, direction)
                    }
                    onCloseWorkspace={() => onCloseWorkspace(workspace.id)}
                    onMove={setMoving}
                    onRename={startRename}
                  />
                ))}
              </ul>
            )}
          </div>

          {project ? <ImportClaudeButton projectId={project.id} /> : null}
          <ResizeHandle width={width} onWidthChange={onWidthChange} />
        </aside>
      )}

      {renaming ? (
        <RenameDialog
          key={renaming.id}
          title={t(`${RENAME_TEXTS[renaming.kind]}.renameTitle`)}
          description={t(`${RENAME_TEXTS[renaming.kind]}.renameDescription`)}
          label={t(
            renaming.kind === "session"
              ? "panes.terminalName"
              : `${RENAME_TEXTS[renaming.kind]}.name`,
          )}
          initialName={renaming.name}
          onSubmit={(name) => submitRename(renaming, name)}
          onClose={() => setRenaming(null)}
        />
      ) : null}
      <MoveSessionDialog
        sessionId={moving}
        projects={projects}
        workspaces={workspaces}
        onClose={() => setMoving(null)}
      />
    </>
  );
}

const RENAME_TEXTS = {
  project: "projects",
  workspace: "workspaces",
  session: "panes",
} as const;

/** The arrow keys go from row to row, past the buttons beside them. */
function moveFocus(event: ReactKeyboardEvent<HTMLElement>): void {
  if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
  if (event.altKey || event.ctrlKey || event.metaKey) return;
  const rows = [
    ...event.currentTarget.querySelectorAll<HTMLElement>("[data-list-row]"),
  ];
  const focused = event.target instanceof Element ? event.target : null;
  const index = rows.findIndex((row) =>
    row.parentElement?.contains(focused),
  );
  if (index < 0) return;
  event.preventDefault();
  rows[index + (event.key === "ArrowDown" ? 1 : -1)]?.focus();
}

function ResizeHandle({
  width,
  onWidthChange,
}: {
  width: number;
  onWidthChange: (width: number) => void;
}) {
  const { t } = useTranslation();
  const stopRef = useRef<(() => void) | null>(null);
  useEffect(() => () => stopRef.current?.(), []);
  const resize = (next: number) =>
    onWidthChange(Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, next)));

  const start = (event: ReactPointerEvent<HTMLDivElement>) => {
    event.preventDefault();
    const startX = event.clientX;
    const move = (next: PointerEvent) => resize(width + next.clientX - startX);
    const stop = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", stop);
      stopRef.current = null;
    };
    stopRef.current?.();
    stopRef.current = stop;
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", stop);
  };

  return (
    <div
      role="separator"
      aria-label={t("projects.resizeSidebar")}
      aria-orientation="vertical"
      aria-valuemin={MIN_WIDTH}
      aria-valuemax={MAX_WIDTH}
      aria-valuenow={width}
      tabIndex={0}
      className="absolute inset-y-0 -right-1 z-20 w-2 cursor-col-resize outline-none transition-colors duration-150 hover:bg-ring/35 focus-visible:bg-ring/45"
      onPointerDown={start}
      onKeyDown={(event) => {
        const next = {
          ArrowLeft: width - 8,
          ArrowRight: width + 8,
          Home: MIN_WIDTH,
          End: MAX_WIDTH,
        }[event.key];
        if (next === undefined) return;
        event.preventDefault();
        resize(next);
      }}
    />
  );
}
