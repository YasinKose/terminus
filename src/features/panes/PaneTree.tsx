import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowsInSimpleIcon,
  ArrowsOutSimpleIcon,
  DotsSixVerticalIcon,
  EyeSlashIcon,
  SquareSplitHorizontalIcon,
  SquareSplitVerticalIcon,
  XIcon,
} from "@/components/icons";
import { RenameDialog } from "@/components/RenameDialog";
import { TerminalPane } from "@/features/terminal/TerminalPane";
import { focusTerminal } from "@/features/terminal/focusTerminal";
import { pasteClipboard } from "@/features/terminal/paste";
import { resolveSplitCwd } from "@/features/terminal/splitCwd";
import { TerminalStatus } from "@/features/terminal/TerminalStatus";
import { markPaneSeen } from "@/features/notifications/attention";
import { useTerminalStore } from "@/features/terminal/terminalStore";
import { useOverlays } from "@/components/ui/overlay-mark";
import { useUiStore } from "@/features/ui/uiStore";
import { useProfileStore } from "@/features/profiles/profileStore";
import type { ProfileRecord } from "@/lib/tauri/contracts";
import { useCloseRequestStore } from "@/stores/closeRequestStore";
import { DropZoneOverlay } from "./DropZoneOverlay";
import type { DropZone } from "./PaneDragController";
import { PaneContextMenu } from "./PaneContextMenu";
import type { PaneNode, TerminalLeaf } from "./model";
import { createTerminalLeaf } from "./model";
import { dropTargetAt } from "./dropTarget";
import { usePaneDragStore } from "./paneDragStore";
import { SplitContainerView } from "./SplitContainer";
import {
  collectTerminalIds,
  findNode,
  renameTerminal,
  setTerminalProfile,
  splitPane,
  visibleTree,
} from "./tree";
import type { LayoutChange } from "@/features/workspaces/layout";
import { useSessionMemory } from "@/features/sessions/sessionMemory";
import {
  hideSession,
  requestCloseSession,
} from "@/features/sessions/sessionActions";
import { IssueChip } from "@/features/jira/IssueChip";
import { LinkButton } from "@/features/jira/LinkButton";
import { startAgain } from "@/features/terminal/stopped";
import { reportError } from "@/lib/errors";
import { detectDesktopPlatform } from "@/platform/detection";
import { cn } from "@/lib/utils/cn";
import { noteKeyboard } from "@/lib/utils/keyboardPlace";
import { sessionTitle } from "@/features/sessions/sessionTitle";
import { TerminalInfo } from "@/features/sessions/TerminalInfo";
import { useTranslation } from "react-i18next";

export type PaneTreeProps = {
  root: PaneNode;
  projectId: string;
  workspaceId: string;
  activePaneId?: string | null;
  focusedPaneId?: string | null;
  /** Another workspace can be in front of this one. */
  isShown?: boolean;
  onTreeChange: (
    change: LayoutChange,
    options?: { activePaneId?: string },
  ) => void;
  onActivatePane?: (paneId: string) => void;
  onToggleFocusPane?: (paneId: string) => void;
  onDragCommit?: () => void;
};

function TerminalLeafView({
  leaf,
  projectId,
  workspaceId,
  activePaneId,
  focusedLeafId,
  singleLeaf,
  isShown,
  profiles,
  onActivate,
  onDragCommit,
  onRename,
  onSelectProfile,
  onSplit,
  onToggleFocus,
}: {
  leaf: TerminalLeaf;
  projectId: string;
  workspaceId: string;
  activePaneId?: string | null;
  focusedLeafId: string | null;
  singleLeaf: boolean;
  isShown: boolean;
  profiles: ProfileRecord[];
  onActivate?: (paneId: string) => void;
  onDragCommit?: () => void;
  onRename: (terminalId: string, title: string) => void;
  onSelectProfile: (terminalId: string, profileId: string | null) => void;
  onSplit: (terminalId: string, direction: "row" | "column") => void;
  onToggleFocus: () => void;
}) {
  const { t } = useTranslation();
  const hostRef = useRef<HTMLDivElement>(null);
  const [renameOpen, setRenameOpen] = useState(false);
  const drag = usePaneDragStore((s) => s.drag);
  const beginDrag = usePaneDragStore((s) => s.beginDrag);
  const setOver = usePaneDragStore((s) => s.setOver);
  const endDrag = usePaneDragStore((s) => s.endDrag);
  const session = useTerminalStore((s) => s.sessions[leaf.id]);
  const finderOpen = useUiStore((s) => s.finderOpen);
  const isNavigating = useOverlays((s) => s.isNavigating);
  const previewed = useUiStore((s) => s.previewed === leaf.id);
  const focused = activePaneId === leaf.id;
  const isFocused = focusedLeafId === leaf.id;
  const memory = useSessionMemory((s) => s.entries[leaf.id]);
  const displayTitle = sessionTitle(leaf, session, memory);

  const isDragging = drag.status === "dragging";
  const isSource =
    isDragging &&
    drag.source.paneId === leaf.id &&
    drag.source.workspaceId === workspaceId;
  const activeZone: DropZone | null =
    isDragging &&
    drag.over?.kind === "pane" &&
    drag.over.paneId === leaf.id
      ? drag.over.zone
      : null;

  // The pane may go away under the pointer, as when it is hidden by a key.
  useEffect(() => {
    if (!isSource) return;
    const cancel = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      endDrag();
    };
    window.addEventListener("keydown", cancel, true);
    window.addEventListener("pointerup", endDrag);
    window.addEventListener("pointercancel", endDrag);
    return () => {
      window.removeEventListener("keydown", cancel, true);
      window.removeEventListener("pointerup", endDrag);
      window.removeEventListener("pointercancel", endDrag);
      endDrag();
    };
  }, [endDrag, isSource]);

  const onPointerDownHandle = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    e.preventDefault();
    (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
    beginDrag({
      paneId: leaf.id,
      workspaceId,
      projectId,
      pointerId: e.pointerId,
    });
    onActivate?.(leaf.id);
  };

  const onPointerMove = (e: React.PointerEvent) => {
    if (!isDragging || drag.status !== "dragging") return;
    if (drag.source.pointerId !== e.pointerId) return;
    setOver(dropTargetAt(e.clientX, e.clientY));
  };

  const onPointerUp = (e: React.PointerEvent) => {
    if (!isDragging || drag.status !== "dragging") return;
    if (drag.source.pointerId !== e.pointerId) return;
    onDragCommit?.();
    endDrag();
  };

  const onPointerCancel = (e: React.PointerEvent) => {
    if (!isDragging || drag.status !== "dragging") return;
    if (drag.source.pointerId !== e.pointerId) return;
    endDrag();
  };

  const activate = () => {
    markPaneSeen(leaf.id);
    onActivate?.(leaf.id);
  };

  const onMouseDown = (event: React.MouseEvent<HTMLDivElement>) => {
    activate();
    const { button, currentTarget } = event;
    const target = event.target as Element;
    // What a button of it opened is somewhere else on the page.
    if (!currentTarget.contains(target)) return;
    noteKeyboard(currentTarget);
    // The others take it themselves, and an error can be selected.
    const isEmptyPart = !target.closest(
      "button, input, p, .xterm, [data-stopped-terminal]",
    );
    if (button !== 0 || !isEmptyPart) return;
    event.preventDefault();
    focusTerminal(leaf.id);
  };

  /**
   * The middle button pastes, before a program that uses the mouse gets it. On
   * Linux the system does that itself, with the selected text.
   */
  const onMouseDownCapture = (event: React.MouseEvent<HTMLDivElement>) => {
    const isInTerminal = (event.target as Element).closest(".xterm") !== null;
    if (event.button !== 1 || !isInTerminal) return;
    if (detectDesktopPlatform() === "linux") return;
    event.preventDefault();
    event.stopPropagation();
    activate();
    noteKeyboard(event.currentTarget);
    focusTerminal(leaf.id);
    const session = useTerminalStore.getState().sessions[leaf.id];
    if (session?.status === "running") void pasteClipboard(leaf.id);
  };

  const openRenameDialog = () => setRenameOpen(true);

  const hide = () => {
    hideSession(leaf.id).catch((error) =>
      reportError(t("errors.changeLayout"), error),
    );
  };

  const requestClose = () => {
    useCloseRequestStore.getState().requestClose({
      kind: "terminal",
      sessionId: leaf.id,
      workspaceId,
      projectId,
      title: displayTitle,
    });
  };

  return (
    <>
      <PaneContextMenu
        sessionId={leaf.id}
        profiles={profiles}
        selectedProfileId={leaf.profileId}
        isAlone={singleLeaf}
        isEnlarged={isFocused}
        // The terminal keeps the click for the menu.
        onOpen={activate}
        onSplit={(direction) => onSplit(leaf.id, direction)}
        onToggleFocus={onToggleFocus}
        onHide={hide}
        onRename={openRenameDialog}
        onSelectProfile={(profileId) => onSelectProfile(leaf.id, profileId)}
        onStop={
          leaf.tmuxSession
            ? null
            : () => requestCloseSession(leaf.id, { stops: true })
        }
        onContinue={() => startAgain(leaf.id, projectId)}
        onClose={requestClose}
      >
        <div
          ref={hostRef}
          data-testid={`pane-leaf-${leaf.id}`}
          data-pane-id={leaf.id}
          data-active-pane={focused ? "true" : "false"}
          data-previewed={previewed || undefined}
          className="terminus-pane group/pane relative h-full min-h-0 w-full min-w-0"
          onMouseDownCapture={onMouseDownCapture}
          onMouseDown={onMouseDown}
          onFocus={(event) => {
            // The keyboard gets here too, and shortcuts act on this pane then.
            if (
              !focused &&
              event.target.closest(".xterm, [data-stopped-terminal]")
            ) {
              onActivate?.(leaf.id);
            }
          }}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={onPointerCancel}
        >
          <div className="flex h-full min-h-0 flex-col overflow-hidden">
            <div
              className={
                focused
                  ? "group/header @container/header flex h-8 shrink-0 items-center gap-1 border-b border-border/90 bg-surface-raised px-1.5"
                  : "group/header @container/header flex h-8 shrink-0 items-center gap-1 border-b border-border/70 bg-chrome/75 px-1.5"
              }
            >
              <button
                type="button"
                data-testid={`pane-drag-handle-${leaf.id}`}
                className="inline-flex size-6 cursor-grab items-center justify-center rounded-md text-muted-foreground outline-none transition-colors duration-150 hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/35 active:cursor-grabbing"
                onPointerDown={onPointerDownHandle}
                aria-label={t("panes.drag")}
              >
                <DotsSixVerticalIcon aria-hidden className="size-3.5" />
              </button>
              <button
                type="button"
                className={cn(
                  "group/title flex min-w-0 items-center gap-1 rounded-md px-1 py-0.5 text-left outline-none transition-colors duration-150 hover:bg-accent/65 focus-visible:ring-2 focus-visible:ring-ring/35",
                  // The issue stands right beside the name.
                  !memory?.jira && "flex-1",
                )}
                aria-label={t("panes.renameNamed", { name: displayTitle })}
                title={t("panes.rename")}
                onClick={(event) => {
                  event.stopPropagation();
                  openRenameDialog();
                }}
              >
                <TerminalStatus
                  sessionId={leaf.id}
                  title={displayTitle}
                  className="min-w-0 flex-1"
                />
              </button>
              {memory?.jira ? (
                <>
                  <IssueChip link={memory.jira} />
                  <span className="flex-1" />
                </>
              ) : null}
              {/* In a narrow pane the name needs the room more. */}
              <div
                data-buttons={isFocused ? "stay" : "come"}
                className={cn(
                  "flex shrink-0 items-center gap-1",
                  !isFocused &&
                    "w-0 overflow-hidden group-hover/pane:w-auto group-hover/pane:overflow-visible focus-within:w-auto focus-within:overflow-visible",
                )}
              >
                <button
                  type="button"
                  data-testid={`split-pane-h-${leaf.id}`}
                  // There is no room for all of them in a narrow pane, which is
                  // hardly split like this once more. The menu has it too.
                  className="inline-flex size-6 shrink-0 @max-[240px]/header:hidden items-center justify-center rounded-md text-muted-foreground opacity-0 outline-none transition duration-150 group-hover/pane:opacity-100 hover:bg-accent hover:text-foreground focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring/35"
                  aria-label={t("panes.menu.splitRight")}
                  onClick={(e) => {
                    e.stopPropagation();
                    onSplit(leaf.id, "row");
                  }}
                >
                  <SquareSplitHorizontalIcon aria-hidden className="size-3.5" />
                </button>
                <button
                  type="button"
                  data-testid={`split-pane-v-${leaf.id}`}
                  className="inline-flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground opacity-0 outline-none transition duration-150 group-hover/pane:opacity-100 hover:bg-accent hover:text-foreground focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring/35"
                  aria-label={t("panes.menu.splitDown")}
                  onClick={(e) => {
                    e.stopPropagation();
                    onSplit(leaf.id, "column");
                  }}
                >
                  <SquareSplitVerticalIcon aria-hidden className="size-3.5" />
                </button>
                {!singleLeaf ? (
                  <button
                    type="button"
                    data-testid={`focus-pane-${leaf.id}`}
                    aria-pressed={isFocused}
                    aria-label={isFocused ? t("panes.unfocus") : t("panes.focus")}
                    className={
                      isFocused
                        ? "inline-flex size-6 shrink-0 items-center justify-center rounded-md text-foreground outline-none transition duration-150 hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring/35"
                        : "inline-flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground opacity-0 outline-none transition duration-150 group-hover/pane:opacity-100 hover:bg-accent hover:text-foreground focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring/35"
                    }
                    onClick={(e) => {
                      e.stopPropagation();
                      onToggleFocus();
                    }}
                  >
                    {isFocused ? (
                      <ArrowsInSimpleIcon aria-hidden className="size-3.5" />
                    ) : (
                      <ArrowsOutSimpleIcon aria-hidden className="size-3.5" />
                    )}
                  </button>
                ) : null}
                <button
                  type="button"
                  className="inline-flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground opacity-0 outline-none transition duration-150 group-hover/pane:opacity-100 hover:bg-accent hover:text-foreground focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring/35"
                  aria-label={t("panes.hide")}
                  title={t("panes.hide")}
                  onClick={(e) => {
                    e.stopPropagation();
                    hide();
                  }}
                >
                  <EyeSlashIcon aria-hidden className="size-3.5" />
                </button>
              </div>
              <LinkButton
                sessionId={leaf.id}
                title={displayTitle}
                // Another one can be large, in place of this one.
                isShown={isShown && (focusedLeafId === null || isFocused)}
              />
              <TerminalInfo sessionId={leaf.id} title={displayTitle} />
              <button
                type="button"
                data-testid={`close-pane-${leaf.id}`}
                className="inline-flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground outline-none transition-colors duration-150 hover:bg-destructive/15 hover:text-destructive focus-visible:ring-2 focus-visible:ring-ring/35"
                aria-label={t("terminal.close")}
                onClick={(e) => {
                  e.stopPropagation();
                  requestClose();
                }}
              >
                <XIcon aria-hidden className="size-3.5" />
              </button>
            </div>
            <div className="min-h-0 flex-1">
              <TerminalPane
                sessionId={leaf.id}
                projectId={projectId}
                profileId={leaf.profileId}
                initialCwd={leaf.initialCwd || null}
                tmuxSession={leaf.tmuxSession}
                // The user writes in the field that finds terminals.
                focused={focused && !finderOpen && !isNavigating}
              />
            </div>
          </div>
          <DropZoneOverlay
            visible={isDragging && !isSource}
            activeZone={activeZone}
          />
        </div>
      </PaneContextMenu>

      {renameOpen ? (
        <RenameDialog
          title={t("panes.renameTitle")}
          description={t("panes.renameDescription")}
          label={t("panes.terminalName")}
          initialName={displayTitle}
          onSubmit={(name) => onRename(leaf.id, name)}
          onClose={() => setRenameOpen(false)}
        />
      ) : null}
    </>
  );
}

export function PaneTree({
  root,
  projectId,
  workspaceId,
  activePaneId = null,
  focusedPaneId = null,
  isShown = true,
  onTreeChange,
  onActivatePane,
  onToggleFocusPane,
  onDragCommit,
}: PaneTreeProps) {
  const profiles = useProfileStore((state) => state.profiles);

  const visible = useMemo(() => visibleTree(root), [root]);
  const focusedLeafId =
    focusedPaneId && findNode(visible, focusedPaneId) ? focusedPaneId : null;

  const handleRenameTerminal = useCallback(
    (terminalId: string, title: string) =>
      onTreeChange((current) => renameTerminal(current, terminalId, title)),
    [onTreeChange],
  );

  const handleSelectProfile = useCallback(
    (terminalId: string, profileId: string | null) =>
      onTreeChange((current) =>
        setTerminalProfile(current, terminalId, profileId),
      ),
    [onTreeChange],
  );

  const handleSplit = useCallback(
    async (terminalId: string, direction: "row" | "column") => {
      const initialCwd = await resolveSplitCwd(terminalId);
      const leaf = createTerminalLeaf(crypto.randomUUID(), { initialCwd });
      onTreeChange(
        (current) =>
          splitPane(current, terminalId, direction, leaf, crypto.randomUUID()),
        { activePaneId: leaf.id },
      );
    },
    [onTreeChange],
  );

  const renderNode = useCallback(
    (node: PaneNode): React.ReactNode => {
      if (node.type === "terminal") {
        return (
          <TerminalLeafView
            leaf={node}
            projectId={projectId}
            workspaceId={workspaceId}
            activePaneId={activePaneId}
            focusedLeafId={focusedLeafId}
            singleLeaf={collectTerminalIds(visible).length === 1}
            isShown={isShown}
            profiles={profiles}
            onActivate={onActivatePane}
            onDragCommit={onDragCommit}
            onRename={handleRenameTerminal}
            onSelectProfile={handleSelectProfile}
            onSplit={(id, direction) => void handleSplit(id, direction)}
            onToggleFocus={() => onToggleFocusPane?.(node.id)}
          />
        );
      }

      return (
        <SplitContainerView
          node={node}
          focusedLeafId={focusedLeafId}
          onTreeChange={onTreeChange}
          renderChild={renderNode}
        />
      );
    },
    [
      activePaneId,
      focusedLeafId,
      handleRenameTerminal,
      handleSelectProfile,
      handleSplit,
      isShown,
      onActivatePane,
      onDragCommit,
      onToggleFocusPane,
      onTreeChange,
      profiles,
      projectId,
      visible,
      workspaceId,
    ],
  );

  if (!visible) return null;
  return (
    <div
      data-testid="pane-tree"
      data-root-id={root.id}
      data-workspace-id={workspaceId}
      className="h-full min-h-0 w-full min-w-0"
    >
      {renderNode(visible)}
    </div>
  );
}
