import { create } from "zustand";
import { useEditorStore } from "@/features/editor/editorStore";

export type SidePanelId = "git" | "snippets" | "tasks" | "tmux" | null;

/** Text for a terminal, and for which of its shells it was meant. */
export type PasteRequest = {
  sessionId: string;
  shell: number | undefined;
  text: string;
};

export interface UiStoreState {
  sidebarCollapsed: boolean;
  sidebarWidth: number;
  setSidebarCollapsed: (collapsed: boolean) => void;
  setSidebarWidth: (width: number) => void;
  toggleSidebar: () => void;
  sidePanel: SidePanelId;
  setSidePanel: (panel: SidePanelId) => void;
  toggleSidePanel: (panel: Exclude<SidePanelId, null>) => void;
  gitPanelOpen: boolean;
  setGitPanelOpen: (open: boolean) => void;
  toggleGitPanel: () => void;
  toggleSnippetsPanel: () => void;
  toggleTasksPanel: () => void;
  toggleTmuxPanel: () => void;
  /** Closing the side panel would lose what the user has begun in it. */
  panelHoldsWork: boolean;
  setPanelHoldsWork: (holdsWork: boolean) => void;
  /** Pane whose search bar is open. */
  terminalSearch: { sessionId: string; requestId: number } | null;
  openTerminalSearch: (sessionId: string) => void;
  closeTerminalSearch: () => void;
  /** The field that finds a terminal is open and has the keyboard. */
  finderOpen: boolean;
  setFinderOpen: (open: boolean) => void;
  /** The window with what agents ask, and the terminal to begin with. */
  questions: { first: string | null } | null;
  openQuestions: (first?: string) => void;
  closeQuestions: () => void;
  /** Terminals whose card with what happens there stays open. */
  shownInfo: Record<string, true>;
  toggleInfo: (sessionId: string) => void;
  /** Terminal that the user wants in another workspace. */
  moving: string | null;
  setMoving: (sessionId: string | null) => void;
  /** Lines that a shell would run one by one, until the user has agreed. */
  pasteQuestion: PasteRequest | null;
  setPasteQuestion: (question: UiStoreState["pasteQuestion"]) => void;
  /** Terminal on screen only while the user looks through what was found. */
  previewed: string | null;
  setPreviewed: (sessionId: string | null) => void;
  focusedPanes: Record<string, string | null>;
  setFocusedPane: (workspaceId: string, paneId: string | null) => void;
  toggleFocusedPane: (workspaceId: string, paneId: string) => void;
  clearFocusedPanes: (workspaceIds: string[]) => void;
  /** The list beside the project icons: one project, or who waits for you. */
  sidebarView: "project" | "waiting";
  setSidebarView: (view: UiStoreState["sidebarView"]) => void;
  toggleWaiting: () => void;
  /**
   * Workspaces whose last terminal was moved away. An empty workspace normally
   * starts a shell by itself, which nobody asked for here.
   */
  keptEmpty: Record<string, true>;
  keepWorkspaceEmpty: (workspaceId: string) => void;
  stopKeepingEmpty: (workspaceId: string) => void;
  /** Workspaces whose terminals are being ended; none may start there. */
  closingWorkspaces: string[];
  startClosing: (workspaceIds: string[]) => void;
  stopClosing: (workspaceIds: string[]) => void;
  /** The user agreed to quit; no workspace shows its panes, not even a new one. */
  quitting: boolean;
  setQuitting: (quitting: boolean) => void;
}

export const useUiStore = create<UiStoreState>((set, get) => ({
  sidebarCollapsed: false,
  sidebarWidth: 256,
  setSidebarCollapsed: (collapsed) => set({ sidebarCollapsed: collapsed }),
  setSidebarWidth: (width) =>
    set({ sidebarWidth: Math.min(360, Math.max(220, width)) }),
  toggleSidebar: () =>
    set((s) => ({ sidebarCollapsed: !s.sidebarCollapsed })),
  sidePanel: null,
  setSidePanel: (panel) => {
    // First: when there is no room for both, the editor asks who came last.
    if (panel) useEditorStore.setState({ openedLast: "panel" });
    set({ sidePanel: panel, gitPanelOpen: panel === "git" });
  },
  toggleSidePanel: (panel) =>
    get().setSidePanel(get().sidePanel === panel ? null : panel),
  gitPanelOpen: false,
  setGitPanelOpen: (open) => {
    if (open) get().setSidePanel("git");
    else if (get().sidePanel === "git") get().setSidePanel(null);
  },
  toggleGitPanel: () => get().toggleSidePanel("git"),
  toggleSnippetsPanel: () => get().toggleSidePanel("snippets"),
  toggleTasksPanel: () => get().toggleSidePanel("tasks"),
  toggleTmuxPanel: () => get().toggleSidePanel("tmux"),
  panelHoldsWork: false,
  setPanelHoldsWork: (holdsWork) => set({ panelHoldsWork: holdsWork }),
  terminalSearch: null,
  openTerminalSearch: (sessionId) =>
    set((s) => ({
      terminalSearch: {
        sessionId,
        requestId: (s.terminalSearch?.requestId ?? 0) + 1,
      },
    })),
  closeTerminalSearch: () => set({ terminalSearch: null }),
  finderOpen: false,
  setFinderOpen: (open) => set({ finderOpen: open }),
  questions: null,
  openQuestions: (first) => set({ questions: { first: first ?? null } }),
  closeQuestions: () => set({ questions: null }),
  shownInfo: {},
  toggleInfo: (sessionId) =>
    set((s) => {
      const { [sessionId]: isShown, ...others } = s.shownInfo;
      return { shownInfo: isShown ? others : { ...others, [sessionId]: true } };
    }),
  moving: null,
  setMoving: (sessionId) => set({ moving: sessionId }),
  pasteQuestion: null,
  setPasteQuestion: (question) => set({ pasteQuestion: question }),
  previewed: null,
  setPreviewed: (sessionId) => set({ previewed: sessionId }),
  focusedPanes: {},
  setFocusedPane: (workspaceId, paneId) =>
    set((s) => ({
      focusedPanes: { ...s.focusedPanes, [workspaceId]: paneId },
    })),
  toggleFocusedPane: (workspaceId, paneId) =>
    set((s) => ({
      focusedPanes: {
        ...s.focusedPanes,
        [workspaceId]:
          s.focusedPanes[workspaceId] === paneId ? null : paneId,
      },
    })),
  clearFocusedPanes: (workspaceIds) =>
    set((s) => {
      const next = { ...s.focusedPanes };
      for (const id of workspaceIds) delete next[id];
      return { focusedPanes: next };
    }),
  sidebarView: "project",
  setSidebarView: (view) => set({ sidebarView: view }),
  toggleWaiting: () =>
    set((s) =>
      s.sidebarView === "waiting" && !s.sidebarCollapsed
        ? { sidebarView: "project" }
        : { sidebarView: "waiting", sidebarCollapsed: false },
    ),
  keptEmpty: {},
  keepWorkspaceEmpty: (workspaceId) =>
    set((s) => ({ keptEmpty: { ...s.keptEmpty, [workspaceId]: true } })),
  stopKeepingEmpty: (workspaceId) =>
    set((s) => {
      const { [workspaceId]: _kept, ...keptEmpty } = s.keptEmpty;
      return { keptEmpty };
    }),
  closingWorkspaces: [],
  startClosing: (workspaceIds) =>
    set((s) => ({
      closingWorkspaces: [...s.closingWorkspaces, ...workspaceIds],
    })),
  // One of each: a workspace and its project can be closing at the same time.
  stopClosing: (workspaceIds) =>
    set((s) => {
      const closingWorkspaces = [...s.closingWorkspaces];
      for (const id of workspaceIds) {
        const index = closingWorkspaces.indexOf(id);
        if (index >= 0) closingWorkspaces.splice(index, 1);
      }
      return { closingWorkspaces };
    }),
  quitting: false,
  setQuitting: (quitting) => set({ quitting }),
}));
