import {
  Activity,
  BellDot,
  CircleAlert,
  CircleCheck,
  CircleDashed,
  CircleDot,
  CircleHelp,
  Eye,
  EyeOff,
  LoaderCircle,
  LogOut,
  SquareTerminal,
  type LucideIcon,
} from "lucide-react";
import { memo } from "react";
import { useTranslation } from "react-i18next";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import { useAttentionStore } from "@/features/notifications/attention";
import type { TerminalLeaf } from "@/features/panes/model";
import { usePaneDragStore } from "@/features/panes/paneDragStore";
import { useTerminalStore } from "@/features/terminal/terminalStore";
import { useUiStore } from "@/features/ui/uiStore";
import { useWorkspaceStore } from "@/features/workspaces/workspaceStore";
import { reportError } from "@/lib/errors";
import type { WorkspaceView } from "@/lib/tauri/contracts";
import { cn } from "@/lib/utils/cn";
import { rowState, type RowState } from "./rowState";
import { hideSession, requestCloseSession, showSession } from "./sessionActions";
import { useSessionMemory } from "./sessionMemory";
import { sessionTitle } from "./sessionTitle";
import { useSessionDrag } from "./useSessionDrag";

const ICONS: Record<RowState, { Icon: LucideIcon; className: string }> = {
  blocked: { Icon: CircleHelp, className: "text-status-warning" },
  failed: { Icon: CircleAlert, className: "text-status-danger" },
  notice: { Icon: BellDot, className: "text-status-warning" },
  finished: { Icon: CircleCheck, className: "text-status-success" },
  working: {
    Icon: LoaderCircle,
    className: "text-primary animate-spin motion-reduce:animate-none",
  },
  active: { Icon: Activity, className: "text-status-success" },
  unread: { Icon: CircleDot, className: "text-status-info" },
  quiet: { Icon: SquareTerminal, className: "text-muted-foreground" },
  exited: { Icon: LogOut, className: "text-muted-foreground" },
  notStarted: { Icon: CircleDashed, className: "text-muted-foreground" },
};

export type SessionRowProps = {
  leaf: TerminalLeaf;
  workspace: WorkspaceView;
  /** In the bell's list every row says why it is there. */
  view: "project" | "waiting";
  onMove: (sessionId: string) => void;
  onRename: (sessionId: string, title: string) => void;
};

export const SessionRow = memo(function SessionRow({
  leaf,
  workspace,
  view,
  onMove,
  onRename,
}: SessionRowProps) {
  const { t } = useTranslation();
  const { id } = leaf;
  const session = useTerminalStore((s) => s.sessions[id]);
  const memory = useSessionMemory((s) => s.entries[id]);
  const waiting = useAttentionStore((s) => s.waiting[id]);
  const program = useAttentionStore((s) => s.programs[id]);
  const workspaceActive = useWorkspaceStore(
    (s) => s.activeWorkspaceId === workspace.id,
  );
  const maximised = useUiStore((s) => s.focusedPanes[workspace.id]);
  const previewed = useUiStore((s) => s.previewed);
  const dragged = usePaneDragStore(
    (s) => s.drag.status === "dragging" && s.drag.source.paneId === id,
  );
  const startDrag = useSessionDrag({
    paneId: id,
    workspaceId: workspace.id,
    projectId: workspace.projectId,
  });

  const name = sessionTitle(leaf, session, memory);
  const state = rowState(session, waiting, program);
  const stateLabel = t(`sessions.states.${state}`);
  const { Icon, className: iconClass } = ICONS[state];
  const message = state === "blocked" ? program?.message : null;
  const detail =
    message || (state === "blocked" || view === "waiting" ? stateLabel : null);

  const onScreenNow =
    workspaceActive && !leaf.hidden && (!maximised || maximised === id);
  const eyeOpen = view === "project" ? !leaf.hidden : onScreenNow;
  const current = previewed
    ? previewed === id
    : onScreenNow && workspace.activePaneId === id;

  const run = (action: Promise<void>) => {
    action.catch((error) => reportError(t("errors.changeLayout"), error));
  };
  const toggle = () => run(eyeOpen ? hideSession(id) : showSession(id));

  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <div
          className={cn(
            "group/session flex min-w-0 items-start rounded-md transition-colors duration-150",
            current ? "bg-primary/12" : "hover:bg-accent/60",
            dragged && "opacity-50",
          )}
        >
          <button
            type="button"
            data-list-row
            data-testid={`session-row-${id}`}
            data-state={state}
            aria-current={current ? "true" : undefined}
            title={`${name} · ${stateLabel}`}
            className={cn(
              "flex min-w-0 flex-1 touch-none items-start gap-2 rounded-md py-1.5 pl-2 text-left text-xs outline-none select-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
              eyeOpen || current ? "text-foreground" : "text-muted-foreground",
            )}
            onPointerDown={startDrag}
            onClick={() => run(showSession(id))}
          >
            <Icon
              aria-hidden
              className={cn("mt-px size-3.5 shrink-0", iconClass)}
            />
            <span className="min-w-0 flex-1">
              <span className="block truncate" translate="no">
                {name}
              </span>
              {detail ? (
                <span
                  className={cn(
                    "mt-0.5 block truncate text-[11px]",
                    state === "blocked"
                      ? "text-status-warning"
                      : "text-muted-foreground",
                  )}
                >
                  {detail}
                </span>
              ) : null}
            </span>
            {detail === stateLabel ? null : (
              <span className="sr-only">{stateLabel}</span>
            )}
          </button>
          <button
            type="button"
            data-testid={`session-eye-${id}`}
            aria-pressed={eyeOpen}
            aria-label={t("sessions.onScreen", { name })}
            title={t(eyeOpen ? "sessions.hideHint" : "sessions.showHint")}
            className={cn(
              "m-0.5 inline-flex size-6 shrink-0 items-center justify-center rounded-md outline-none transition-colors duration-150 hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
              eyeOpen ? "text-foreground/80" : "text-muted-foreground/70",
            )}
            onClick={toggle}
          >
            {eyeOpen ? (
              <Eye aria-hidden className="size-3.5" />
            ) : (
              <EyeOff aria-hidden className="size-3.5" />
            )}
          </button>
        </div>
      </ContextMenuTrigger>
      <ContextMenuContent className="min-w-44">
        <ContextMenuItem onSelect={toggle}>
          {t(eyeOpen ? "sessions.menu.hide" : "sessions.menu.show")}
        </ContextMenuItem>
        <ContextMenuItem onSelect={() => onMove(id)}>
          {t("sessions.menu.move")}
        </ContextMenuItem>
        <ContextMenuItem onSelect={() => onRename(id, name)}>
          {t("sessions.menu.rename")}
        </ContextMenuItem>
        <ContextMenuSeparator />
        <ContextMenuItem
          variant="destructive"
          onSelect={() => requestCloseSession(id)}
        >
          {t("sessions.menu.close")}
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  );
});
