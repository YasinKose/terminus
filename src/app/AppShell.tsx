import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useState,
} from "react";
import { Titlebar } from "@/app/Titlebar";
import { TooltipProvider } from "@/components/ui/tooltip";
import { CommandPalette } from "@/features/command-palette/CommandPalette";
import { useCommandActions } from "@/features/command-palette/useCommandActions";
import { ProjectSidebar } from "@/features/projects/ProjectSidebar";
import { WorkspaceNavigatorHost } from "@/features/navigation/WorkspaceNavigatorHost";
import type { NavigatorSelection } from "@/features/navigation/workspaceNavigatorModel";
import { findTerminal } from "@/features/notifications/findTerminal";
import { openProjectFolder } from "@/features/projects/openProjectFolder";
import { useProjectStore } from "@/features/projects/projectStore";
import { SettingsSheet } from "@/features/settings/SettingsSheet";
import { ShortcutHost } from "@/features/settings/ShortcutHost";
import { useSettingsStore } from "@/features/settings/settingsStore";
import { useSourcePreviewStore } from "@/features/source-preview/sourcePreviewStore";
import { TerminalFinder } from "@/features/terminal-finder/TerminalFinder";
import { TerminalsSearchDialog } from "@/features/terminal-search/TerminalsSearchDialog";
import { useUiStore } from "@/features/ui/uiStore";
import { parseRoot } from "@/features/panes/parseRoot";
import { WorkspaceArea } from "@/features/workspaces/WorkspaceArea";
import {
  changeLayout,
  terminalsIn,
  toRecord,
} from "@/features/workspaces/layout";
import { useWorkspaceStore } from "@/features/workspaces/workspaceStore";
import { reportError } from "@/lib/errors";
import type { WorkspaceRecord } from "@/lib/tauri/contracts";
import type { DialogApi } from "@/lib/tauri/dialog";
import { tauriDialogApi } from "@/lib/tauri/dialog";
import type { WorkspaceApi } from "@/lib/tauri/workspaces";
import { useCloseRequestStore } from "@/stores/closeRequestStore";
import { FolderOpen, Layers3 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils/cn";
import { useTranslation } from "react-i18next";

const GitPanel = lazy(() =>
  import("@/features/git/GitPanel").then((module) => ({
    default: module.GitPanel,
  })),
);
const SnippetsPanel = lazy(() =>
  import("@/features/snippets/SnippetsPanel").then((module) => ({
    default: module.SnippetsPanel,
  })),
);
const TasksPanel = lazy(() =>
  import("@/features/tasks/TasksPanel").then((module) => ({
    default: module.TasksPanel,
  })),
);
const TmuxPanel = lazy(() =>
  import("@/features/tmux/TmuxPanel").then((module) => ({
    default: module.TmuxPanel,
  })),
);
const SourcePreviewWorkspace = lazy(() =>
  import("@/features/source-preview/SourcePreviewWorkspace").then((module) => ({
    default: module.SourcePreviewWorkspace,
  })),
);

export type AppShellProps = {
  dialogApi?: DialogApi;
  workspaceApi?: WorkspaceApi;
};

export function AppShell({
  dialogApi = tauriDialogApi,
}: AppShellProps) {
  const { t } = useTranslation();
  const projects = useProjectStore((s) => s.projects);
  const activeProjectId = useProjectStore((s) => s.activeProjectId);
  const renameProject = useProjectStore((s) => s.renameProject);
  const selectProject = useProjectStore((s) => s.selectProject);
  const selectWorkspace = useProjectStore((s) => s.selectWorkspace);

  const workspaces = useWorkspaceStore((s) => s.workspaces);
  const activeWorkspaceId = useWorkspaceStore((s) => s.activeWorkspaceId);
  const saveWorkspace = useWorkspaceStore((s) => s.saveWorkspace);
  const reorderWorkspace = useWorkspaceStore((s) => s.reorderWorkspace);
  const listForProject = useWorkspaceStore((s) => s.listForProject);

  const sidebarCollapsed = useUiStore((s) => s.sidebarCollapsed);
  const sidebarWidth = useUiStore((s) => s.sidebarWidth);
  const setSidebarWidth = useUiStore((s) => s.setSidebarWidth);
  const sidePanel = useUiStore((s) => s.sidePanel);
  const setSidePanel = useUiStore((s) => s.setSidePanel);
  const sourceActive = useSourcePreviewStore((s) => s.active);
  const sourceProjectId = useSourcePreviewStore((s) => s.projectId);
  const openSource = useSourcePreviewStore((s) => s.open);
  const closeSource = useSourcePreviewStore((s) => s.close);
  const zenMode = useSettingsStore((s) => s.zenMode);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [terminalsSearchOpen, setTerminalsSearchOpen] = useState(false);
  const openTerminalsSearch = useCallback(
    () => setTerminalsSearchOpen(true),
    [],
  );
  const previewedId = useUiStore((s) => s.previewed);
  const commandContext = useCommandActions({
    setPaletteOpen,
    openTerminalsSearch,
  });

  // Only what is drawn follows a preview; what the user is in stays the same.
  const previewed = useMemo(
    () => (previewedId ? findTerminal(workspaces, previewedId) : null),
    [previewedId, workspaces],
  );
  const shownProjectId = previewed?.workspace.projectId ?? activeProjectId;
  const shownWorkspaceId = previewed?.workspace.id ?? activeWorkspaceId;
  const projectWorkspaces = shownProjectId
    ? listForProject(shownProjectId)
    : [];
  const shownProject =
    projects.find((project) => project.id === shownProjectId) ?? null;
  const shownWorkspace =
    workspaces.find((workspace) => workspace.id === shownWorkspaceId) ?? null;
  const sourceOpen =
    sourceActive &&
    sourceProjectId !== null &&
    sourceProjectId === activeProjectId;
  const sourceVisible = sourceOpen && !previewed;

  useEffect(() => {
    if (sourceActive && sourceProjectId !== activeProjectId) {
      closeSource();
    }
  }, [activeProjectId, closeSource, sourceActive, sourceProjectId]);

  const runAction = useCallback(
    (title: string, action: () => Promise<void>): void => {
      void action().catch((error) => reportError(title, error));
    },
    [],
  );

  const handleOpenProject = useCallback(
    () => openProjectFolder(dialogApi),
    [dialogApi],
  );

  const handleSelectWorkspace = useCallback(
    async (projectId: string, workspaceId: string) => {
      closeSource();
      await selectWorkspace(projectId, workspaceId);
    },
    [closeSource, selectWorkspace],
  );

  const handleNavigatorCommit = useCallback(
    async ({ projectId, workspaceId }: NavigatorSelection) => {
      closeSource();
      if (workspaceId) {
        await selectWorkspace(projectId, workspaceId);
        return;
      }
      await selectProject(projectId);
    },
    [closeSource, selectProject, selectWorkspace],
  );

  const handleRenameWorkspace = useCallback(
    (workspaceId: string, name: string) =>
      changeLayout(async () => {
        const store = useWorkspaceStore.getState();
        const ws = store.getWorkspace(workspaceId);
        if (!ws) return;
        const record = toRecord(ws, parseRoot(ws.rootJson));
        await store.saveWorkspace({ ...record, name });
      }),
    [],
  );

  const handleCreateWorkspace = useCallback(async (projectId: string) => {
    closeSource();
    const existing = listForProject(projectId);
    const id = crypto.randomUUID();
    const position =
      existing.length === 0
        ? 0
        : Math.max(...existing.map((w) => w.position)) + 1;
    const record: WorkspaceRecord = {
      id,
      projectId,
      name: t("workspaces.defaultName", { number: existing.length + 1 }),
      rootJson: null,
      activePaneId: null,
      position,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };
    const saved = await saveWorkspace(record);
    await selectWorkspace(projectId, saved.id);
  }, [
    closeSource,
    listForProject,
    saveWorkspace,
    selectWorkspace,
    t,
  ]);

  const handleCloseWorkspace = useCallback(
    (workspaceId: string) => {
      const ws = workspaces.find((w) => w.id === workspaceId);
      if (!ws) return;
      useCloseRequestStore.getState().requestClose({
        kind: "workspace",
        workspaceId,
        projectId: ws.projectId,
        name: ws.name,
        terminalIds: terminalsIn([ws]),
      });
    },
    [workspaces],
  );

  const handleCloseProject = useCallback(
    (projectId: string) => {
      const project = projects.find((p) => p.id === projectId);
      if (!project) return;
      const projectWs = listForProject(projectId);
      useCloseRequestStore.getState().requestClose({
        kind: "project",
        projectId,
        name: project.displayName,
        terminalIds: terminalsIn(projectWs),
        workspaceCount: projectWs.length,
      });
    },
    [listForProject, projects],
  );

  return (
    <TooltipProvider delayDuration={300}>
      <div className="flex h-full min-h-0 flex-col overflow-hidden bg-background text-foreground">
        <a
          href="#workspace-main"
          className="fixed left-3 top-2 z-[70] -translate-y-16 rounded-lg bg-primary px-3 py-2 text-xs font-semibold text-primary-foreground shadow-dialog outline-none transition-transform focus:translate-y-0"
        >
          {t("app.shell.skipToWorkspace")}
        </a>
        <Titlebar
          onOpenSettings={() => commandContext.openSettings()}
          onOpenPalette={() => commandContext.openPalette()}
          projectName={shownProject?.displayName}
          workspaceName={shownWorkspace?.name}
          onNewTerminal={
            activeProjectId
              ? () => {
                  closeSource();
                  void commandContext.newTerminal();
                }
              : undefined
          }
          onSplitHorizontal={
            activeProjectId
              ? () => {
                  closeSource();
                  void commandContext.splitHorizontal();
                }
              : undefined
          }
          onSplitVertical={
            activeProjectId
              ? () => {
                  closeSource();
                  void commandContext.splitVertical();
                }
              : undefined
          }
          workspaceActionsDisabled={!activeWorkspaceId}
        />
        <div className="flex min-h-0 flex-1">
          {!zenMode && (
            <ProjectSidebar
              projects={projects}
              workspaces={workspaces}
              activeProjectId={shownProjectId}
              activeWorkspaceId={shownWorkspaceId}
              collapsed={sidebarCollapsed}
              width={sidebarWidth}
              onWidthChange={setSidebarWidth}
              onOpenProject={() => {
                runAction(t("errors.openProject"), handleOpenProject);
              }}
              onSelectProject={(id) => {
                closeSource();
                runAction(t("errors.selectProject"), () => selectProject(id));
              }}
              onCloseProject={handleCloseProject}
              onRenameProject={(projectId, name) => {
                runAction(t("errors.renameProject"), () =>
                  renameProject(projectId, name),
                );
              }}
              onSelectWorkspace={(projectId, workspaceId) => {
                runAction(t("errors.selectWorkspace"), () =>
                  handleSelectWorkspace(projectId, workspaceId),
                );
              }}
              onCreateWorkspace={(projectId) => {
                runAction(t("errors.createWorkspace"), () =>
                  handleCreateWorkspace(projectId),
                );
              }}
              onCloseWorkspace={handleCloseWorkspace}
              onRenameWorkspace={(workspaceId, name) => {
                runAction(t("errors.renameWorkspace"), () =>
                  handleRenameWorkspace(workspaceId, name),
                );
              }}
              onMoveWorkspace={(workspaceId, direction) => {
                runAction(t("errors.reorderWorkspace"), () =>
                  changeLayout(() => reorderWorkspace(workspaceId, direction)),
                );
              }}
            />
          )}
          <div className="flex min-h-0 min-w-0 flex-1 flex-col">
            {shownProjectId ? (
              <>
                <main
                  id="workspace-main"
                  tabIndex={-1}
                  className="@container/workbench relative flex min-h-0 flex-1 outline-none"
                >
                  <div className="relative min-h-0 min-w-0 flex-1">
                    <div
                      className={cn(
                        "absolute inset-0",
                        sourceVisible && "invisible pointer-events-none",
                      )}
                      aria-hidden={sourceVisible || undefined}
                      inert={sourceVisible || undefined}
                    >
                      <WorkspaceArea
                        projectId={shownProjectId}
                        workspaces={projectWorkspaces}
                        activeWorkspaceId={shownWorkspaceId}
                        previewed={previewed}
                      />
                    </div>
                    {sourceOpen ? (
                      <div
                        className={cn(
                          "absolute inset-0",
                          !sourceVisible && "invisible pointer-events-none",
                        )}
                        aria-hidden={!sourceVisible || undefined}
                        inert={!sourceVisible || undefined}
                      >
                        <Suspense fallback={<SourcePreviewFallback />}>
                          <SourcePreviewWorkspace />
                        </Suspense>
                      </div>
                    ) : null}
                  </div>
                  {sidePanel && activeProjectId ? (
                    <Suspense fallback={<SidePanelFallback />}>
                      {sidePanel === "git" ? (
                        <GitPanel
                          projectId={activeProjectId}
                          open
                          onClose={() => setSidePanel(null)}
                          onOpenSource={(file) => {
                            void openSource(
                              activeProjectId,
                              file.path,
                              file.status,
                            );
                          }}
                        />
                      ) : null}
                      {sidePanel === "snippets" ? (
                        <SnippetsPanel
                          projectId={activeProjectId}
                          open
                          onClose={() => setSidePanel(null)}
                        />
                      ) : null}
                      {sidePanel === "tasks" ? (
                        <TasksPanel
                          projectId={activeProjectId}
                          open
                          onClose={() => setSidePanel(null)}
                        />
                      ) : null}
                      {sidePanel === "tmux" ? (
                        <TmuxPanel
                          projectId={activeProjectId}
                          open
                          onClose={() => setSidePanel(null)}
                        />
                      ) : null}
                    </Suspense>
                  ) : null}
                </main>
              </>
            ) : (
              <main
                id="workspace-main"
                tabIndex={-1}
                className="flex h-full flex-col items-center justify-center p-8 text-center outline-none"
              >
                <div className="flex max-w-sm flex-col items-center">
                  <div className="mb-5 inline-flex size-12 items-center justify-center rounded-2xl border border-border bg-surface-raised text-primary shadow-panel">
                    <Layers3 aria-hidden className="size-5" />
                  </div>
                  <h1 className="text-lg font-semibold tracking-[-0.015em]">
                    {t("app.shell.chooseProject")}
                  </h1>
                  <p className="mt-1.5 text-sm leading-6 text-muted-foreground text-pretty">
                    {t("app.shell.chooseProjectDescription")}
                  </p>
                </div>
                <Button
                  type="button"
                  className="mt-5"
                  onClick={() => {
                    runAction(t("errors.openProject"), handleOpenProject);
                  }}
                >
                  <FolderOpen aria-hidden className="size-4" />
                  {t("app.empty.openProject")}
                </Button>
              </main>
            )}
          </div>
        </div>
        <SettingsSheet />
        <CommandPalette
          open={paletteOpen}
          onOpenChange={setPaletteOpen}
          context={commandContext}
        />
        <TerminalsSearchDialog
          open={terminalsSearchOpen}
          onOpenChange={setTerminalsSearchOpen}
        />
        <TerminalFinder />
        <ShortcutHost context={commandContext} />
        <WorkspaceNavigatorHost
          projects={projects}
          workspaces={workspaces}
          activeProjectId={activeProjectId}
          activeWorkspaceId={activeWorkspaceId}
          onCommit={handleNavigatorCommit}
        />
      </div>
    </TooltipProvider>
  );
}

function SidePanelFallback() {
  const { t } = useTranslation();

  return (
    <aside
      className="absolute inset-y-0 right-0 z-30 flex h-full w-[min(22rem,100%)] shrink-0 flex-col border-l border-border/90 bg-chrome shadow-dialog @4xl/workbench:static @4xl/workbench:z-auto @4xl/workbench:shadow-none"
      aria-label={t("app.shell.loadingWorkbenchPanel")}
      aria-busy="true"
    >
      <div className="flex h-11 items-center gap-2 border-b border-border/80 px-3">
        <span className="size-3.5 animate-pulse rounded bg-primary/35" />
        <span className="h-2.5 w-24 animate-pulse rounded bg-muted" />
      </div>
      <div className="space-y-2 p-3">
        <span className="block h-8 animate-pulse rounded-lg bg-surface-raised" />
        <span className="block h-16 animate-pulse rounded-lg bg-surface-raised" />
        <span className="block h-16 animate-pulse rounded-lg bg-surface-raised" />
      </div>
      <span className="sr-only">{t("app.shell.loadingPanel")}</span>
    </aside>
  );
}

function SourcePreviewFallback() {
  const { t } = useTranslation();

  return (
    <div
      className="grid h-full grid-rows-[3.5rem_1fr_1.75rem] overflow-hidden bg-background"
      aria-label={t("app.shell.loadingSourcePreview")}
      role="status"
    >
      <div className="flex items-center gap-2.5 border-b border-border/80 bg-chrome px-4">
        <span className="size-8 animate-pulse rounded-lg bg-primary/15 motion-reduce:animate-none" />
        <span className="h-2.5 w-36 animate-pulse rounded-full bg-muted motion-reduce:animate-none" />
      </div>
      <div className="grid grid-cols-[3.25rem_1fr]">
        <div className="border-r border-border/60 bg-surface-sunken/70" />
        <div className="space-y-3 p-6">
          <span className="block h-2 w-3/4 animate-pulse rounded bg-muted motion-reduce:animate-none" />
          <span className="block h-2 w-1/2 animate-pulse rounded bg-muted motion-reduce:animate-none" />
          <span className="block h-2 w-5/6 animate-pulse rounded bg-muted motion-reduce:animate-none" />
        </div>
      </div>
      <div className="border-t border-border/70 bg-chrome" />
    </div>
  );
}
