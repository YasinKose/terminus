import { PlusIcon, XIcon } from "@/components/icons";
import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { useAttentionStore } from "@/features/notifications/attention";
import { countWaiting } from "@/features/notifications/findTerminal";
import { parseRoot } from "@/features/panes/parseRoot";
import { usePaneDragStore } from "@/features/panes/paneDragStore";
import { collectTerminals } from "@/features/panes/tree";
import { WaitingBadge } from "@/features/projects/WaitingBadge";
import { WorkspaceContextMenu } from "@/features/workspaces/WorkspaceContextMenu";
import type { WorkspaceView } from "@/lib/tauri/contracts";
import { cn } from "@/lib/utils/cn";
import { requestCloseWorkspace } from "./sessionActions";
import { SessionRow, type SessionRowProps } from "./SessionRow";

const ACTION =
  "inline-flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground opacity-0 outline-none transition-[opacity,background-color,color] duration-150 group-hover/workspace:opacity-100 group-focus-within/workspace:opacity-100 hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset";

export type WorkspaceSectionProps = {
  workspace: WorkspaceView;
  active: boolean;
  isFirst: boolean;
  isLast: boolean;
  onSelect: () => void;
  onAddTerminal: () => void;
  onRenameWorkspace: () => void;
  onMoveWorkspace: (direction: -1 | 1) => void;
  onCloseWorkspace: () => void;
} & Pick<SessionRowProps, "onMove" | "onRename">;

/** A workspace and all its terminals, on screen or not. */
export function WorkspaceSection({
  workspace,
  active,
  isFirst,
  isLast,
  onSelect,
  onAddTerminal,
  onRenameWorkspace,
  onMoveWorkspace,
  onCloseWorkspace,
  onMove,
  onRename,
}: WorkspaceSectionProps) {
  const { t } = useTranslation();
  const { id, name, rootJson } = workspace;
  const leaves = useMemo(
    () => collectTerminals(parseRoot(rootJson)),
    [rootJson],
  );
  const waitingCount = useAttentionStore((s) =>
    countWaiting(rootJson, s.waiting),
  );
  const isTarget = usePaneDragStore(
    (s) =>
      s.drag.status === "dragging" &&
      s.drag.over?.kind === "workspace" &&
      s.drag.over.workspaceId === id,
  );

  return (
    <li
      data-workspace-drop-id={id}
      data-testid={`workspace-section-${id}`}
      className={cn(
        "rounded-lg transition-colors duration-150",
        isTarget && "bg-primary/12 ring-1 ring-primary ring-inset",
      )}
    >
      <div className="group/workspace flex min-w-0 items-center pr-0.5">
        <WorkspaceContextMenu
          canMoveLeft={!isFirst}
          canMoveRight={!isLast}
          onRename={onRenameWorkspace}
          onMove={onMoveWorkspace}
          onStop={() => requestCloseWorkspace(id, { stops: true })}
          onClose={onCloseWorkspace}
        >
          <button
            type="button"
            data-list-row
            data-testid={`workspace-tree-item-${id}`}
            aria-current={active ? "page" : undefined}
            className={cn(
              "flex h-7 min-w-0 flex-1 items-center gap-1.5 rounded-md px-2 text-left text-xs outline-none transition-colors duration-150 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
              active
                ? "font-semibold text-foreground"
                : "font-medium text-muted-foreground hover:text-foreground",
            )}
            onClick={onSelect}
            onDoubleClick={onRenameWorkspace}
          >
            <span className="min-w-0 truncate">{name}</span>
            <span className="font-mono text-[10px] font-normal text-muted-foreground tabular-nums">
              <span aria-hidden>{leaves.length}</span>
              <span className="sr-only">
                {t("workspaces.terminalCount", { count: leaves.length })}
              </span>
            </span>
            <WaitingBadge
              testId={`workspace-waiting-${id}`}
              count={waitingCount}
            />
          </button>
        </WorkspaceContextMenu>
        <button
          type="button"
          data-testid={`add-terminal-${id}`}
          aria-label={t("sessions.newIn", { name })}
          title={t("sessions.newIn", { name })}
          className={ACTION}
          onClick={onAddTerminal}
        >
          <PlusIcon aria-hidden className="size-3.5" />
        </button>
        <button
          type="button"
          data-testid={`close-workspace-${id}`}
          aria-label={t("workspaces.closeNamed", { name })}
          title={t("workspaces.closeNamed", { name })}
          className={ACTION}
          onClick={onCloseWorkspace}
        >
          <XIcon aria-hidden className="size-3.5" />
        </button>
      </div>
      {leaves.length > 0 ? (
        <ul className="pl-1.5">
          {leaves.map((leaf) => (
            <li
              key={leaf.id}
              className="[contain-intrinsic-size:auto_1.75rem] [content-visibility:auto]"
            >
              <SessionRow
                leaf={leaf}
                workspace={workspace}
                view="project"
                onMove={onMove}
                onRename={onRename}
              />
            </li>
          ))}
        </ul>
      ) : null}
    </li>
  );
}
