import { useCallback, useMemo } from "react";
import { toast } from "sonner";
import { useAttentionStore } from "@/features/notifications/attention";
import type { Edge } from "@/features/panes/model";
import { parseRoot } from "@/features/panes/parseRoot";
import { collectVisibleIds, findNeighborPane } from "@/features/panes/tree";
import { useProjectStore } from "@/features/projects/projectStore";
import { useSettingsStore } from "@/features/settings/settingsStore";
import {
  addTerminal,
  hideSession,
  goBack,
  nextWaitingSession,
  requestCloseSession,
  showSession,
} from "@/features/sessions/sessionActions";
import { getDefaultTerminalRuntimeRegistryIfInitialized } from "@/features/terminal/runtime";
import { useUiStore } from "@/features/ui/uiStore";
import { activatePane, currentPane } from "@/features/workspaces/layout";
import { useWorkspaceStore } from "@/features/workspaces/workspaceStore";
import type { WorkspaceRecord } from "@/lib/tauri/contracts";
import { detectDesktopPlatform } from "@/platform/detection";
import type { CommandContext } from "./commandRegistry";
import { useTranslation } from "react-i18next";

/** Selects a pane and takes the keyboard along, even back to the saved one. */
async function goToPane(workspaceId: string, paneId: string): Promise<void> {
  await activatePane(workspaceId, paneId);
  const { activeWorkspaceId } = useWorkspaceStore.getState();
  if (activeWorkspaceId !== workspaceId) return;
  if (currentPane(workspaceId) !== paneId) return;
  getDefaultTerminalRuntimeRegistryIfInitialized()?.get(paneId)?.focus();
}

export function useCommandActions(options: {
  setPaletteOpen: (open: boolean) => void;
  openTerminalsSearch: () => void;
}): CommandContext {
  const { setPaletteOpen, openTerminalsSearch } = options;
  const { t } = useTranslation();

  const projects = useProjectStore((s) => s.projects);
  const activeProjectId = useProjectStore((s) => s.activeProjectId);
  const selectProject = useProjectStore((s) => s.selectProject);
  const selectWorkspace = useProjectStore((s) => s.selectWorkspace);

  const workspaces = useWorkspaceStore((s) => s.workspaces);
  const activeWorkspaceId = useWorkspaceStore((s) => s.activeWorkspaceId);
  const saveWorkspace = useWorkspaceStore((s) => s.saveWorkspace);
  const listForProject = useWorkspaceStore((s) => s.listForProject);

  const toggleSidebar = useUiStore((s) => s.toggleSidebar);
  const toggleWaiting = useUiStore((s) => s.toggleWaiting);
  const setFinderOpen = useUiStore((s) => s.setFinderOpen);
  const closeTerminalSearch = useUiStore((s) => s.closeTerminalSearch);
  const toggleGitPanel = useUiStore((s) => s.toggleGitPanel);
  const toggleSnippetsPanel = useUiStore((s) => s.toggleSnippetsPanel);
  const toggleTasksPanel = useUiStore((s) => s.toggleTasksPanel);
  const toggleTmuxPanel = useUiStore((s) => s.toggleTmuxPanel);
  const setSettingsOpen = useSettingsStore((s) => s.setSettingsOpen);
  const toggleZenMode = useSettingsStore((s) => s.toggleZenMode);

  const newWorkspace = useCallback(async () => {
    if (!activeProjectId) return;
    const existing = listForProject(activeProjectId);
    const id = crypto.randomUUID();
    const position =
      existing.length === 0
        ? 0
        : Math.max(...existing.map((w) => w.position)) + 1;
    const record: WorkspaceRecord = {
      id,
      projectId: activeProjectId,
      name: t("workspaces.defaultName", { number: existing.length + 1 }),
      rootJson: null,
      activePaneId: null,
      position,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };
    const saved = await saveWorkspace(record);
    await selectWorkspace(activeProjectId, saved.id);
  }, [activeProjectId, listForProject, saveWorkspace, selectWorkspace, t]);

  const addToActive = useCallback(
    async (direction: "row" | "column") => {
      if (activeWorkspaceId) await addTerminal(activeWorkspaceId, { direction });
    },
    [activeWorkspaceId],
  );

  /** The terminal the user works in; a hidden one never is. */
  const findCurrent = useCallback(
    () => (activeWorkspaceId ? currentPane(activeWorkspaceId) : null),
    [activeWorkspaceId],
  );

  const closePane = useCallback(() => {
    const paneId = findCurrent();
    if (paneId) requestCloseSession(paneId);
  }, [findCurrent]);

  const hidePane = useCallback(async () => {
    const paneId = findCurrent();
    if (paneId) await hideSession(paneId);
  }, [findCurrent]);

  const nextWaiting = useCallback(async () => {
    const sessionId = nextWaitingSession();
    if (sessionId) await showSession(sessionId);
    else {
      const here = Object.keys(useAttentionStore.getState().waiting).length > 0;
      toast.info(t(here ? "sessions.waiting.onlyThis" : "sessions.waiting.empty"));
    }
  }, [t]);

  const previousTerminal = useCallback(async () => {
    if (!(await goBack())) toast.info(t("sessions.noPrevious"));
  }, [t]);

  const findInTerminal = useCallback(() => {
    const paneId = findCurrent();
    if (paneId) useUiStore.getState().openTerminalSearch(paneId);
  }, [findCurrent]);

  const goToCommand = useCallback(
    (direction: "previous" | "next") => {
      const paneId = findCurrent();
      const runtime = paneId
        ? getDefaultTerminalRuntimeRegistryIfInitialized()?.get(paneId)
        : null;
      if (runtime && !runtime.goToCommand(direction)) {
        toast.info(t("terminal.wholeScreen.title"), {
          id: "whole-screen",
          description: t("terminal.wholeScreen.commands"),
        });
      }
    },
    [findCurrent, t],
  );

  const focusNeighborPane = useCallback(
    async (side: Edge) => {
      const current = findCurrent();
      if (!activeWorkspaceId || !current) return;
      const ws = useWorkspaceStore.getState().getWorkspace(activeWorkspaceId);
      const root = parseRoot(ws?.rootJson);
      const target = root ? findNeighborPane(root, current, side) : null;
      if (!target) return;
      const ui = useUiStore.getState();
      if (ui.focusedPanes[activeWorkspaceId]) {
        ui.setFocusedPane(activeWorkspaceId, target);
      }
      await goToPane(activeWorkspaceId, target);
    },
    [activeWorkspaceId, findCurrent],
  );

  const toggleFocusPane = useCallback(async () => {
    if (!activeWorkspaceId) return;
    const ui = useUiStore.getState();
    if (ui.focusedPanes[activeWorkspaceId]) {
      ui.setFocusedPane(activeWorkspaceId, null);
      return;
    }
    const ws = useWorkspaceStore.getState().getWorkspace(activeWorkspaceId);
    const target = findCurrent();
    if (!target || collectVisibleIds(parseRoot(ws?.rootJson)).length < 2) {
      return;
    }
    ui.setFocusedPane(activeWorkspaceId, target);
    await goToPane(activeWorkspaceId, target);
  }, [activeWorkspaceId, findCurrent]);

  const nextWorkspace = useCallback(async () => {
    if (!activeProjectId) return;
    const list = listForProject(activeProjectId);
    if (list.length === 0) return;
    const idx = list.findIndex((w) => w.id === activeWorkspaceId);
    const next = list[(idx + 1) % list.length];
    if (next) await selectWorkspace(activeProjectId, next.id);
  }, [activeProjectId, activeWorkspaceId, listForProject, selectWorkspace]);

  const prevWorkspace = useCallback(async () => {
    if (!activeProjectId) return;
    const list = listForProject(activeProjectId);
    if (list.length === 0) return;
    const idx = list.findIndex((w) => w.id === activeWorkspaceId);
    const prev = list[(idx - 1 + list.length) % list.length];
    if (prev) await selectWorkspace(activeProjectId, prev.id);
  }, [activeProjectId, activeWorkspaceId, listForProject, selectWorkspace]);

  return useMemo(
    () => ({
      openSettings: () => setSettingsOpen(true),
      toggleSidebar,
      toggleFocus: () => {
        void toggleFocusPane();
      },
      toggleZen: toggleZenMode,
      toggleGitPanel,
      toggleSnippetsPanel,
      toggleTasksPanel,
      toggleTmuxPanel,
      openPalette: () => setPaletteOpen(true),
      newWorkspace,
      newTerminal: () => addToActive("row"),
      splitHorizontal: () => addToActive("row"),
      splitVertical: () => addToActive("column"),
      closePane,
      hidePane,
      toggleWaiting,
      nextWaiting,
      previousTerminal,
      findInTerminal,
      findInTerminals: openTerminalsSearch,
      askForTerminal: () => {
        if (detectDesktopPlatform() === "windows") {
          toast.info(t("terminalFinder.notOnWindows"));
          return;
        }
        // Its field would take the keyboard when the terminals come back.
        closeTerminalSearch();
        setFinderOpen(true);
      },
      goToCommand,
      focusNeighborPane,
      nextWorkspace,
      prevWorkspace,
      selectProject: (projectId: string) => selectProject(projectId),
      selectWorkspace: (workspaceId: string) =>
        activeProjectId
          ? selectWorkspace(activeProjectId, workspaceId)
          : Promise.resolve(),
      projects: projects.map((p) => ({
        id: p.id,
        displayName: p.displayName,
      })),
      workspaces: workspaces.map((w) => ({
        id: w.id,
        name: w.name,
        projectId: w.projectId,
      })),
      activeProjectId,
    }),
    [
      activeProjectId,
      addToActive,
      closePane,
      findInTerminal,
      goToCommand,
      openTerminalsSearch,
      setFinderOpen,
      closeTerminalSearch,
      focusNeighborPane,
      hidePane,
      newWorkspace,
      nextWaiting,
      nextWorkspace,
      prevWorkspace,
      previousTerminal,
      projects,
      selectProject,
      selectWorkspace,
      setPaletteOpen,
      setSettingsOpen,
      toggleFocusPane,
      toggleZenMode,
      toggleGitPanel,
      toggleSnippetsPanel,
      toggleTasksPanel,
      toggleTmuxPanel,
      toggleSidebar,
      toggleWaiting,
      workspaces,
    ],
  );
}
