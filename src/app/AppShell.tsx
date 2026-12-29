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
import { TerminalSwitcher } from "@/features/navigation/TerminalSwitcher";
import { findTerminal } from "@/features/notifications/findTerminal";
import { useEditorStore } from "@/features/editor/editorStore";
import { focusEditor } from "@/features/editor/focusCode";
import { goBehindJira } from "@/features/jira/goBehindJira";
import { JiraArea } from "@/features/jira/JiraArea";
import { LinkDialog } from "@/features/jira/LinkDialog";
import { openProjectFolder } from "@/features/projects/openProjectFolder";
import { useProjectStore } from "@/features/projects/projectStore";
import { AgentQuestions } from "@/features/agents/AgentQuestions";
import { SettingsSheet } from "@/features/settings/SettingsSheet";
import { ShortcutHost } from "@/features/settings/ShortcutHost";
import { useSettingsStore } from "@/features/settings/settingsStore";
import { TerminalFinder } from "@/features/terminal-finder/TerminalFinder";
import { TerminalsSearchDialog } from "@/features/terminal-search/TerminalsSearchDialog";
import {
  revealTerminals,
  useTerminalCover,
  useUiStore,
} from "@/features/ui/uiStore";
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
import { MoveSessionDialog } from "@/features/sessions/MoveSessionDialog";
import { requestCloseWorkspace } from "@/features/sessions/sessionActions";
import { isQuiet } from "@/features/terminal/mayTakeKeyboard";
import { useKeyboardHome } from "@/features/terminal/useKeyboardHome";
import { PasteQuestion } from "@/features/terminal/PasteQuestion";
import { useCloseRequestStore } from "@/stores/closeRequestStore";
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
const EditorArea = lazy(() =>
  import("@/features/editor/EditorArea").then((module) => ({
    default: module.EditorArea,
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
  const editorOpen = useEditorStore((s) => s.isOpen);
  const editorCovers = useEditorStore((s) => s.isOpen && s.covers);
  const openFile = useEditorStore((s) => s.openFile);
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
  const selectedSessionId =
    workspaces.find((workspace) => workspace.id === activeWorkspaceId)
      ?.activePaneId ?? null;
  // Not during a preview: the terminal that is looked at is behind the editor.
  const terminalsHidden = editorCovers && previewedId === null;
  const isBehindJira = useTerminalCover() === "jira";

  // Its terminals would stay behind the editor or Jira. When it only took the
  // place of one that was closed, the user is still in their file or issue.
  useEffect(() => {
    if (!isQuiet()) void goBehindJira(async () => revealTerminals());
  }, [activeWorkspaceId]);

  useKeyboardHome();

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
    (projectId: string, workspaceId: string) =>
      goBehindJira(async () => {
        revealTerminals();
        await selectWorkspace(projectId, workspaceId);
      }),
    [selectWorkspace],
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
    revealTerminals();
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
  }, [listForProject, saveWorkspace, selectWorkspace, t]);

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
              ? (profileId) => void commandContext.newTerminal(profileId)
              : undefined
          }
          onSplitHorizontal={
            activeProjectId
              ? () => void commandContext.splitHorizontal()
              : undefined
          }
          onSplitVertical={
            activeProjectId
              ? () => void commandContext.splitVertical()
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
                runAction(t("errors.selectProject"), () =>
                  goBehindJira(async () => {
                    revealTerminals();
                    await selectProject(id);
                  }),
                );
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
              onCloseWorkspace={requestCloseWorkspace}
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
            <main
              id="workspace-main"
              tabIndex={-1}
              className="@container/workbench relative flex min-h-0 flex-1 outline-none"
            >
              {/* Without a position: the panels take theirs from the one above. */}
              <div
                className={cn(
                  "flex min-h-0 min-w-0 flex-1",
                  isBehindJira && "invisible pointer-events-none",
                )}
                aria-hidden={isBehindJira || undefined}
                inert={isBehindJira || undefined}
              >
                {shownProjectId ? (
                  <>
                    {/* An editor over the terminals leaves the panel free. */}
                    <div className="relative flex min-h-0 min-w-0 flex-1">
                      <div className="relative min-w-0 flex-1">
                        <div
                          className={cn(
                            "absolute inset-0",
                            terminalsHidden && "invisible pointer-events-none",
                          )}
                          aria-hidden={terminalsHidden || undefined}
                          inert={terminalsHidden || undefined}
                        >
                          <WorkspaceArea
                            projectId={shownProjectId}
                            workspaces={projectWorkspaces}
                            activeWorkspaceId={shownWorkspaceId}
                            previewed={previewed}
                          />
                        </div>
                      </div>
                      {editorOpen && activeProjectId ? (
                        <Suspense fallback={null}>
                          <EditorArea
                            projectId={activeProjectId}
                            sessionId={selectedSessionId}
                          />
                        </Suspense>
                      ) : null}
                    </div>
                    {sidePanel && activeProjectId ? (
                      <Suspense fallback={<SidePanelFallback />}>
                        {sidePanel === "git" ? (
                          <GitPanel
                            projectId={activeProjectId}
                            sessionId={selectedSessionId}
                            open
                            onClose={() => setSidePanel(null)}
                            onOpenSource={(root, file) => {
                              void openFile(
                                { projectId: activeProjectId, root },
                                file.path,
                              );
                              focusEditor();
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
                  </>
                ) : (
                  <div className="flex min-w-0 flex-1 flex-col items-center justify-center p-8 text-center">
                    <div className="flex max-w-sm flex-col items-center">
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
                      {t("app.empty.openProject")}
                    </Button>
                  </div>
                )}
              </div>
              <JiraArea />
            </main>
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
        <AgentQuestions />
        <MoveSessionDialog projects={projects} workspaces={workspaces} />
        <LinkDialog workspaces={workspaces} />
        <PasteQuestion />
        <ShortcutHost context={commandContext} />
        <TerminalSwitcher />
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
