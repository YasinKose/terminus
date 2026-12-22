import { useCallback, useId, useMemo, useRef, useState } from "react";
import {
  EyeOff,
  GripVertical,
  Maximize2,
  Minimize2,
  Pencil,
  SquareSplitHorizontal,
  SquareSplitVertical,
  X,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { TerminalPane } from "@/features/terminal/TerminalPane";
import { resolveSplitCwd } from "@/features/terminal/splitCwd";
import { TerminalStatus } from "@/features/terminal/TerminalStatus";
import {
  markPaneSeen,
  useAttentionStore,
} from "@/features/notifications/attention";
import { useTerminalStore } from "@/features/terminal/terminalStore";
import { useProfileStore } from "@/features/profiles/profileStore";
import { paneProfileLabel } from "@/features/profiles/profileModel";
import type { ProfileRecord } from "@/lib/tauri/contracts";
import { useCloseRequestStore } from "@/stores/closeRequestStore";
import { DropZoneOverlay } from "./DropZoneOverlay";
import {
  hitTestDropZone,
  type DropZone,
} from "./PaneDragController";
import { PaneContextMenu } from "./PaneContextMenu";
import type { PaneNode, TerminalLeaf } from "./model";
import { createTerminalLeaf } from "./model";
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
import { hideSession } from "@/features/sessions/sessionActions";
import { reportError } from "@/lib/errors";
import { sessionTitle } from "@/features/sessions/sessionTitle";
import { useTranslation } from "react-i18next";

export type PaneTreeProps = {
  root: PaneNode;
  projectId: string;
  workspaceId: string;
  activePaneId?: string | null;
  focusedPaneId?: string | null;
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
  const renameInputId = useId();
  const [renameOpen, setRenameOpen] = useState(false);
  const [renameValue, setRenameValue] = useState("");
  const drag = usePaneDragStore((s) => s.drag);
  const beginDrag = usePaneDragStore((s) => s.beginDrag);
  const setOver = usePaneDragStore((s) => s.setOver);
  const endDrag = usePaneDragStore((s) => s.endDrag);
  const session = useTerminalStore((s) => s.sessions[leaf.id]);
  const attention = useAttentionStore((s) => s.waiting[leaf.id] ?? null);
  const focused = activePaneId === leaf.id;
  const isFocused = focusedLeafId === leaf.id;
  const memory = useSessionMemory((s) => s.entries[leaf.id]);
  const displayTitle = sessionTitle(leaf, session, memory);
  const profileLabel = paneProfileLabel(
    leaf.profileId,
    profiles,
    t("settings.profiles.systemShell"),
  );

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
    const el = document.elementFromPoint(e.clientX, e.clientY) as HTMLElement | null;
    const paneEl = el?.closest?.("[data-pane-id]") as HTMLElement | null;
    const workspaceEl = el?.closest?.(
      "[data-workspace-drop-id]",
    ) as HTMLElement | null;

    if (workspaceEl) {
      const wsId = workspaceEl.getAttribute("data-workspace-drop-id");
      if (wsId) {
        setOver({ kind: "workspace", workspaceId: wsId });
        return;
      }
    }

    if (paneEl) {
      const paneId = paneEl.getAttribute("data-pane-id");
      if (!paneId) return;
      const rect = paneEl.getBoundingClientRect();
      const zone = hitTestDropZone(e.clientX, e.clientY, {
        left: rect.left,
        top: rect.top,
        width: rect.width,
        height: rect.height,
      });
      setOver({ kind: "pane", paneId, zone });
      return;
    }

    setOver(null);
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

  const openRenameDialog = () => {
    setRenameValue(displayTitle);
    setRenameOpen(true);
  };

  const submitRename = () => {
    const nextTitle = renameValue.trim();
    if (!nextTitle) return;
    onRename(leaf.id, nextTitle);
    setRenameOpen(false);
  };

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
      terminalCount: 1,
    });
  };

  return (
    <>
      <PaneContextMenu
        profiles={profiles}
        selectedProfileId={leaf.profileId}
        onSplit={(direction) => onSplit(leaf.id, direction)}
        onToggleFocus={onToggleFocus}
        onHide={hide}
        onRename={openRenameDialog}
        onSelectProfile={(profileId) => onSelectProfile(leaf.id, profileId)}
        onClose={requestClose}
      >
        <div
          ref={hostRef}
          data-testid={`pane-leaf-${leaf.id}`}
          data-pane-id={leaf.id}
          data-active-pane={focused ? "true" : "false"}
          className="terminus-pane group/pane relative h-full min-h-0 w-full min-w-0"
          onMouseDown={() => {
            markPaneSeen(leaf.id);
            onActivate?.(leaf.id);
          }}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={onPointerCancel}
        >
          <div className="flex h-full min-h-0 flex-col overflow-hidden">
            <div
              className={
                focused
                  ? "flex h-8 shrink-0 items-center gap-1 border-b border-border/90 bg-surface-raised px-1.5"
                  : "flex h-8 shrink-0 items-center gap-1 border-b border-border/70 bg-chrome/75 px-1.5"
              }
            >
              <button
                type="button"
                data-testid={`pane-drag-handle-${leaf.id}`}
                className="inline-flex size-6 cursor-grab items-center justify-center rounded-md text-muted-foreground outline-none transition-colors duration-150 hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/35 active:cursor-grabbing"
                onPointerDown={onPointerDownHandle}
                aria-label={t("panes.drag")}
              >
                <GripVertical aria-hidden className="size-3.5" />
              </button>
              <button
                type="button"
                className="group/title flex min-w-0 flex-1 items-center gap-1 rounded-md px-1 py-0.5 text-left outline-none transition-colors duration-150 hover:bg-accent/65 focus-visible:ring-2 focus-visible:ring-ring/35"
                aria-label={t("panes.renameNamed", { name: displayTitle })}
                title={t("panes.rename")}
                onClick={(event) => {
                  event.stopPropagation();
                  openRenameDialog();
                }}
              >
                <TerminalStatus
                  status={session?.status ?? "starting"}
                  activity={session?.activity ?? "quiet"}
                  unread={session?.unread ?? false}
                  attention={attention}
                  title={displayTitle}
                  className="min-w-0 flex-1"
                />
                <Pencil
                  aria-hidden
                  className="size-3 shrink-0 text-muted-foreground opacity-0 transition-opacity duration-150 group-hover/title:opacity-80 group-focus-visible/title:opacity-80"
                />
              </button>
              <span
                data-testid={`pane-profile-${leaf.id}`}
                className="max-w-28 shrink-0 truncate rounded-md bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground"
                title={t("panes.profile", { name: profileLabel })}
              >
                {profileLabel}
              </span>
              <button
                type="button"
                data-testid={`split-pane-h-${leaf.id}`}
                className="inline-flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground opacity-0 outline-none transition duration-150 group-hover/pane:opacity-100 hover:bg-accent hover:text-foreground focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring/35"
                aria-label={t("panes.menu.splitRight")}
                onClick={(e) => {
                  e.stopPropagation();
                  onSplit(leaf.id, "row");
                }}
              >
                <SquareSplitHorizontal aria-hidden className="size-3.5" />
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
                <SquareSplitVertical aria-hidden className="size-3.5" />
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
                    <Minimize2 aria-hidden className="size-3.5" />
                  ) : (
                    <Maximize2 aria-hidden className="size-3.5" />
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
                <EyeOff aria-hidden className="size-3.5" />
              </button>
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
                <X aria-hidden className="size-3.5" />
              </button>
            </div>
            <div className="min-h-0 flex-1">
              <TerminalPane
                sessionId={leaf.id}
                projectId={projectId}
                profileId={leaf.profileId}
                initialCwd={leaf.initialCwd || null}
                tmuxSession={leaf.tmuxSession}
                title={displayTitle}
                focused={focused}
                showChrome={false}
              />
            </div>
          </div>
          <DropZoneOverlay
            visible={isDragging && !isSource}
            activeZone={activeZone}
          />
        </div>
      </PaneContextMenu>

      <Dialog open={renameOpen} onOpenChange={setRenameOpen}>
        <DialogContent className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle>{t("panes.renameTitle")}</DialogTitle>
            <DialogDescription>
              {t("panes.renameDescription")}
            </DialogDescription>
          </DialogHeader>
          <form
            className="space-y-5"
            onSubmit={(event) => {
              event.preventDefault();
              submitRename();
            }}
          >
            <div className="space-y-1.5">
              <Label htmlFor={renameInputId}>{t("panes.terminalName")}</Label>
              <Input
                id={renameInputId}
                name="terminal-name"
                autoComplete="off"
                autoFocus
                maxLength={80}
                value={renameValue}
                onChange={(event) => setRenameValue(event.target.value)}
              />
            </div>
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                onClick={() => setRenameOpen(false)}
              >
                {t("common.actions.cancel")}
              </Button>
              <Button type="submit" disabled={!renameValue.trim()}>
                {t("panes.rename")}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}

export function PaneTree({
  root,
  projectId,
  workspaceId,
  activePaneId = null,
  focusedPaneId = null,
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
