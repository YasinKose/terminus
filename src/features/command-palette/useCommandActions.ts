import { useCallback, useMemo } from "react";
import { toast } from "sonner";
import {
  closeChosenTab,
  leaveEditor,
  toggleEditor,
} from "@/features/editor/editorActions";
import { hidesTerminals, useEditorStore } from "@/features/editor/editorStore";
import { focusEditor, isEditorMeant } from "@/features/editor/focusCode";
import { goBehindJira } from "@/features/jira/goBehindJira";
import { useAttentionStore } from "@/features/notifications/attention";
import { findTerminal } from "@/features/notifications/findTerminal";
import { shownTerminal } from "@/features/notifications/goToTerminal";
import type { Edge } from "@/features/panes/model";
import { parseRoot } from "@/features/panes/parseRoot";
import { collectVisibleIds, findNeighborPane } from "@/features/panes/tree";
import { useNewTerminalChoices } from "@/features/profiles/ProfileChoiceMenu";
import { useProfileStore } from "@/features/profiles/profileStore";
import { useProjectStore } from "@/features/projects/projectStore";
import { useSettingsStore } from "@/features/settings/settingsStore";
import {
  addTerminal,
  continueSession,
  hideSession,
  goBack,
  nextWaitingSession,
  requestCloseSession,
  requestCloseWorkspace,
  showSession,
} from "@/features/sessions/sessionActions";
import { focusTerminal } from "@/features/terminal/focusTerminal";
import { getDefaultTerminalRuntimeRegistryIfInitialized } from "@/features/terminal/runtime";
import { isStopped } from "@/features/terminal/stopped";
import { terminalCover, useUiStore } from "@/features/ui/uiStore";
import { activatePane, currentPane } from "@/features/workspaces/layout";
import { useWorkspaceStore } from "@/features/workspaces/workspaceStore";
import type { WorkspaceRecord } from "@/lib/tauri/contracts";
import type { CommandContext } from "./commandRegistry";
import { useTranslation } from "react-i18next";

/** Selects a pane and takes the keyboard along, even back to the saved one. */
async function goToPane(workspaceId: string, paneId: string): Promise<void> {
  await activatePane(workspaceId, paneId);
  const { activeWorkspaceId } = useWorkspaceStore.getState();
  if (activeWorkspaceId !== workspaceId) return;
  if (currentPane(workspaceId) !== paneId) return;
  focusTerminal(paneId);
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

  const terminalChoices = useNewTerminalChoices();

  const toggleSidebar = useUiStore((s) => s.toggleSidebar);
  const toggleWaiting = useUiStore((s) => s.toggleWaiting);
  const setFinderOpen = useUiStore((s) => s.setFinderOpen);
  const openQuestions = useUiStore((s) => s.openQuestions);
  const closeTerminalSearch = useUiStore((s) => s.closeTerminalSearch);
  const toggleJira = useUiStore((s) => s.toggleJira);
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
    await goBehindJira(async () => {
      const saved = await saveWorkspace(record);
      await selectWorkspace(activeProjectId, saved.id);
    });
  }, [activeProjectId, listForProject, saveWorkspace, selectWorkspace, t]);

  const addToActive = useCallback(
    async (direction: "row" | "column", profileId: string | null = null) => {
      if (!activeWorkspaceId) return;
      const ownFolder = useProfileStore
        .getState()
        .profiles.find(({ id }) => id === profileId)?.cwdOverride;
      await addTerminal(activeWorkspaceId, {
        direction,
        // Who chooses a profile with a folder of its own means that folder.
        leaf: { profileId, ...(ownFolder?.trim() ? { initialCwd: "" } : {}) },
      });
    },
    [activeWorkspaceId],
  );

  const closePane = useCallback(() => {
    // A pane that nobody sees is not what the user means.
    if (terminalCover() === "jira") {
      useUiStore.getState().closeJira();
      return;
    }
    // The terminal beside the editor, or behind it, is not what the user means.
    const isPreview = useUiStore.getState().previewed !== null;
    if ((!isPreview && hidesTerminals()) || isEditorMeant()) {
      closeChosenTab();
      return;
    }
    const paneId = shownTerminal();
    if (paneId) requestCloseSession(paneId);
  }, []);

  const stopTerminal = useCallback(() => {
    const paneId = shownTerminal();
    if (!paneId) return;
    const { workspaces } = useWorkspaceStore.getState();
    if (isStopped(paneId)) toast.info(t("sessions.alreadyStopped"));
    else if (findTerminal(workspaces, paneId)?.leaf.tmuxSession) {
      toast.info(t("sessions.runsInTmux"));
    } else requestCloseSession(paneId, { stops: true });
  }, [t]);

  const stopWorkspace = useCallback(() => {
    // Behind Jira, the user cannot see which one it is.
    if (activeWorkspaceId && terminalCover() !== "jira") {
      requestCloseWorkspace(activeWorkspaceId, { stops: true });
    }
  }, [activeWorkspaceId]);

  const continueTerminal = useCallback(async () => {
    const paneId = shownTerminal();
    if (!paneId) return;
    if (isStopped(paneId)) await continueSession(paneId);
    else toast.info(t("sessions.notStopped"));
  }, [t]);

  const hidePane = useCallback(async () => {
    const paneId = shownTerminal();
    if (paneId) await hideSession(paneId);
  }, []);

  const nextWaiting = useCallback(async () => {
    const sessionId = nextWaitingSession();
    if (sessionId) {
      await showSession(sessionId);
      return;
    }
    const { waiting } = useAttentionStore.getState();
    const here = Object.keys(waiting).length > 0;
    // It waits right beside the code.
    if ((shownTerminal() ?? "") in waiting && isEditorMeant()) leaveEditor();
    else {
      toast.info(t(here ? "sessions.waiting.onlyThis" : "sessions.waiting.empty"));
    }
  }, [t]);

  const previousTerminal = useCallback(async () => {
    if (!(await goBack())) toast.info(t("sessions.noPrevious"));
  }, [t]);

  const findInTerminal = useCallback(() => {
    const paneId = shownTerminal();
    if (!paneId || isStopped(paneId)) return;
    useUiStore.getState().openTerminalSearch(paneId);
  }, []);

  const goToCommand = useCallback(
    (direction: "previous" | "next") => {
      const paneId = shownTerminal();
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
    [t],
  );

  const focusNeighborPane = useCallback(
    async (side: Edge) => {
      if (terminalCover() === "jira") return;
      const isPreview = useUiStore.getState().previewed !== null;
      const { isOpen } = useEditorStore.getState();
      const covers = !isPreview && hidesTerminals();
      // The editor is on the right of all terminals, or over them.
      if (covers || isEditorMeant()) {
        if (side === "left" && !covers) leaveEditor();
        return;
      }
      const current = shownTerminal();
      if (!activeWorkspaceId || !current) return;
      const ws = useWorkspaceStore.getState().getWorkspace(activeWorkspaceId);
      const root = parseRoot(ws?.rootJson);
      const target = root ? findNeighborPane(root, current, side) : null;
      if (!target) {
        if (side === "right" && isOpen && !isPreview) focusEditor();
        return;
      }
      const ui = useUiStore.getState();
      if (ui.focusedPanes[activeWorkspaceId]) {
        ui.setFocusedPane(activeWorkspaceId, target);
      }
      await goToPane(activeWorkspaceId, target);
    },
    [activeWorkspaceId],
  );

  const toggleFocusPane = useCallback(async () => {
    if (!activeWorkspaceId || terminalCover() === "jira") return;
    const ui = useUiStore.getState();
    if (ui.focusedPanes[activeWorkspaceId]) {
      ui.setFocusedPane(activeWorkspaceId, null);
      return;
    }
    const ws = useWorkspaceStore.getState().getWorkspace(activeWorkspaceId);
    const visible = collectVisibleIds(parseRoot(ws?.rootJson));
    const target = shownTerminal();
    if (!target || !visible.includes(target) || visible.length < 2) return;
    ui.setFocusedPane(activeWorkspaceId, target);
    await goToPane(activeWorkspaceId, target);
  }, [activeWorkspaceId]);

  const nextWorkspace = useCallback(async () => {
    if (!activeProjectId) return;
    const list = listForProject(activeProjectId);
    if (list.length === 0) return;
    const idx = list.findIndex((w) => w.id === activeWorkspaceId);
    const next = list[(idx + 1) % list.length];
    if (!next) return;
    await goBehindJira(() => selectWorkspace(activeProjectId, next.id));
  }, [activeProjectId, activeWorkspaceId, listForProject, selectWorkspace]);

  const prevWorkspace = useCallback(async () => {
    if (!activeProjectId) return;
    const list = listForProject(activeProjectId);
    if (list.length === 0) return;
    const idx = list.findIndex((w) => w.id === activeWorkspaceId);
    const prev = list[(idx - 1 + list.length) % list.length];
    if (!prev) return;
    await goBehindJira(() => selectWorkspace(activeProjectId, prev.id));
  }, [activeProjectId, activeWorkspaceId, listForProject, selectWorkspace]);

  return useMemo(
    () => ({
      openSettings: () => setSettingsOpen(true),
      toggleSidebar,
      toggleFocus: () => {
        void toggleFocusPane();
      },
      toggleZen: toggleZenMode,
      toggleEditor,
      toggleJira,
      toggleGitPanel,
      toggleSnippetsPanel,
      toggleTasksPanel,
      toggleTmuxPanel,
      openPalette: () => setPaletteOpen(true),
      newWorkspace,
      newTerminal: (profileId?: string | null) => addToActive("row", profileId),
      newTerminalChoices: terminalChoices,
      splitHorizontal: () => addToActive("row"),
      splitVertical: () => addToActive("column"),
      closePane,
      stopTerminal,
      stopWorkspace,
      continueTerminal,
      hidePane,
      toggleWaiting,
      nextWaiting,
      previousTerminal,
      findInTerminal,
      findInTerminals: openTerminalsSearch,
      askForTerminal: () => {
        // Its field would take the keyboard when the terminals come back.
        closeTerminalSearch();
        setFinderOpen(true);
      },
      answerQuestions: () => {
        closeTerminalSearch();
        openQuestions();
      },
      goToCommand,
      focusNeighborPane,
      nextWorkspace,
      prevWorkspace,
      selectProject: (projectId: string) =>
        goBehindJira(() => selectProject(projectId)),
      selectWorkspace: (workspaceId: string) =>
        activeProjectId
          ? goBehindJira(() => selectWorkspace(activeProjectId, workspaceId))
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
      stopTerminal,
      stopWorkspace,
      continueTerminal,
      findInTerminal,
      goToCommand,
      openTerminalsSearch,
      setFinderOpen,
      openQuestions,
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
      terminalChoices,
      toggleFocusPane,
      toggleZenMode,
      toggleJira,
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
