import {
  AlarmIcon,
  BellRingingIcon,
  EyeIcon,
  EyeSlashIcon,
} from "@/components/icons";
import { memo } from "react";
import { useTranslation } from "react-i18next";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import { useAsks } from "@/features/agents/openQuestions";
import {
  snoozeTerminal,
  useAttentionStore,
  wakeTerminal,
} from "@/features/notifications/attention";
import type { TerminalLeaf } from "@/features/panes/model";
import { usePaneDragStore } from "@/features/panes/paneDragStore";
import { useProjectStore } from "@/features/projects/projectStore";
import { useIsStopped } from "@/features/terminal/stopped";
import { useTerminalStore } from "@/features/terminal/terminalStore";
import { terminalCover, useUiStore } from "@/features/ui/uiStore";
import { useWorkspaceStore } from "@/features/workspaces/workspaceStore";
import { reportError } from "@/lib/errors";
import type { WorkspaceView } from "@/lib/tauri/contracts";
import { cn } from "@/lib/utils/cn";
import { rowState, workState } from "./rowState";
import {
  continueSession,
  enlargeSession,
  hideSession,
  requestCloseSession,
  showSession,
} from "./sessionActions";
import { useSessionMemory } from "./sessionMemory";
import { sessionTitle } from "./sessionTitle";
import { Since } from "./Since";
import { StateMark } from "./StateMark";
import { useSessionDrag } from "./useSessionDrag";

const SIDE_BUTTON =
  "my-1.5 inline-flex size-6 shrink-0 items-center justify-center rounded-md outline-none transition duration-150 hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset";

/**
 * The last first click on a row. The list can move under the pointer, so a second
 * one counts only for the same terminal.
 */
let firstClick: { id: string; wasEnlarged: boolean } | null = null;

/** A row that goes to another group must not take the keyboard with it. */
function focusNeighbour(button: HTMLElement): void {
  if (document.activeElement !== button) return;
  const list = button.closest("section")?.parentElement;
  const rows = [
    ...(list?.querySelectorAll<HTMLElement>("[data-list-row]") ?? []),
  ];
  const own = rows.findIndex((row) => row.parentElement?.contains(button));
  (rows[own + 1] ?? rows[own - 1])?.focus();
}

export type SessionRowProps = {
  leaf: TerminalLeaf;
  workspace: WorkspaceView;
  /** In the bell's list every row says why it is there and since when. */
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
  const waitsSince = useAttentionStore((s) => s.since[id]);
  const snooze = useAttentionStore((s) => s.snoozed[id]);
  const project = useProjectStore((s) =>
    view === "waiting"
      ? s.projects.find((item) => item.id === workspace.projectId)?.displayName
      : undefined,
  );
  const workspaceActive = useWorkspaceStore(
    (s) => s.activeWorkspaceId === workspace.id,
  );
  const maximised = useUiStore((s) => s.focusedPanes[workspace.id]);
  const openQuestions = useUiStore((s) => s.openQuestions);
  const asks = useAsks(id);
  const isStopped = useIsStopped(id);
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
  const state =
    view === "waiting"
      ? workState(session, waiting ?? snooze?.reason, program, isStopped)
      : rowState(session, waiting, program, isStopped);
  const stateLabel = t(`sessions.states.${state}`);
  const isNews = Boolean(waiting || snooze);
  const message =
    state === "blocked" || view === "waiting" ? program?.message : null;
  const detail =
    message ||
    (state === "blocked" || (view === "waiting" && isNews) ? stateLabel : null);
  const since = snooze?.since ?? waitsSince ?? program?.since;

  const onScreenNow =
    workspaceActive && !leaf.hidden && (!maximised || maximised === id);
  const eyeOpen = view === "project" ? !leaf.hidden : onScreenNow;
  const current = previewed
    ? previewed === id
    : onScreenNow && workspace.activePaneId === id;

  const run = (action: Promise<void>) => {
    action.catch((error) => reportError(t("errors.changeLayout"), error));
  };
  const show = (clicks: number) => {
    if (clicks !== 2 || firstClick?.id !== id) {
      const isEnlarged =
        current && maximised === id && terminalCover() === null;
      firstClick = { id, wasEnlarged: isEnlarged };
      // Who picks an agent wants to see it, not what else is in its workspace.
      run(view === "waiting" ? enlargeSession(id) : showSession(id));
    } else if (firstClick.wasEnlarged) {
      useUiStore.getState().setFocusedPane(workspace.id, null);
      // Ends what the first click began, and gives the keyboard to the terminal.
      run(showSession(id));
    } else {
      run(enlargeSession(id));
    }
  };
  const toggle = () => run(eyeOpen ? hideSession(id) : showSession(id));
  const putOff = () => (snooze ? wakeTerminal(id) : snoozeTerminal(id));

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
            title={[name, stateLabel, message].filter(Boolean).join(" · ")}
            className={cn(
              "flex min-w-0 flex-1 touch-none items-start gap-2 rounded-md py-1.5 pl-2 text-left text-xs outline-none select-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
              eyeOpen || current ? "text-foreground" : "text-muted-foreground",
            )}
            onPointerDown={startDrag}
            // Not the double click itself, which also comes after a drag.
            onClick={(event) => show(event.detail)}
          >
            <span className="flex h-lh shrink-0 items-center">
              <StateMark state={state} />
            </span>
            <span className="min-w-0 flex-1">
              <span className="block truncate" translate="no">
                {name}
              </span>
              {detail ? (
                <span
                  className={cn(
                    "mt-0.5 text-[11px]",
                    // What it asks tells one row from the others.
                    view === "waiting"
                      ? "line-clamp-2 break-words"
                      : "block truncate",
                    state === "blocked"
                      ? "text-status-warning"
                      : "text-muted-foreground",
                  )}
                >
                  {detail}
                </span>
              ) : null}
              {view === "waiting" ? (
                <span className="mt-0.5 flex min-w-0 gap-1 text-[11px] text-muted-foreground">
                  {since === undefined ? null : (
                    <>
                      <span
                        className={cn(
                          "shrink-0 tabular-nums",
                          isNews && "text-foreground/80",
                        )}
                      >
                        <Since at={since} />
                      </span>
                      <span aria-hidden>·</span>
                    </>
                  )}
                  <span className="truncate" translate="no">
                    {project}
                  </span>
                </span>
              ) : null}
            </span>
            {detail === stateLabel ? null : (
              <span className="sr-only">{stateLabel}</span>
            )}
          </button>
          {view === "waiting" && isNews ? (
            <button
              type="button"
              data-testid={`session-snooze-${id}`}
              aria-label={t(
                snooze ? "sessions.wakeNamed" : "sessions.snoozeNamed",
                { name },
              )}
              title={t(snooze ? "sessions.wakeHint" : "sessions.snoozeHint")}
              className={cn(SIDE_BUTTON, "text-muted-foreground/70")}
              onClick={(event) => {
                focusNeighbour(event.currentTarget);
                putOff();
              }}
            >
              {snooze ? (
                <BellRingingIcon aria-hidden className="size-3.5" />
              ) : (
                <AlarmIcon aria-hidden className="size-3.5" />
              )}
            </button>
          ) : null}
          <button
            type="button"
            data-testid={`session-eye-${id}`}
            aria-pressed={eyeOpen}
            aria-label={t("sessions.onScreen", { name })}
            title={t(eyeOpen ? "sessions.hideHint" : "sessions.showHint")}
            className={cn(
              SIDE_BUTTON,
              "mx-0.5",
              // Which of them are hidden shows at a glance, and only that.
              eyeOpen
                ? "text-foreground/80 opacity-0 group-hover/session:opacity-100 focus-visible:opacity-100"
                : "text-muted-foreground/70",
            )}
            onClick={toggle}
          >
            {eyeOpen ? (
              <EyeIcon aria-hidden className="size-3.5" />
            ) : (
              <EyeSlashIcon aria-hidden className="size-3.5" />
            )}
          </button>
        </div>
      </ContextMenuTrigger>
      <ContextMenuContent className="min-w-44">
        {asks ? (
          <ContextMenuItem onSelect={() => openQuestions(id)}>
            {t("sessions.menu.answer")}
          </ContextMenuItem>
        ) : null}
        <ContextMenuItem onSelect={toggle}>
          {t(eyeOpen ? "sessions.menu.hide" : "sessions.menu.show")}
        </ContextMenuItem>
        {isNews ? (
          <ContextMenuItem onSelect={putOff}>
            {t(snooze ? "sessions.menu.wake" : "sessions.menu.snooze")}
          </ContextMenuItem>
        ) : null}
        <ContextMenuItem onSelect={() => onMove(id)}>
          {t("sessions.menu.move")}
        </ContextMenuItem>
        <ContextMenuItem onSelect={() => onRename(id, name)}>
          {t("sessions.menu.rename")}
        </ContextMenuItem>
        <ContextMenuSeparator />
        {isStopped ? (
          <ContextMenuItem onSelect={() => run(continueSession(id))}>
            {t("sessions.menu.continue")}
          </ContextMenuItem>
        ) : leaf.tmuxSession ? null : (
          <ContextMenuItem
            onSelect={() => requestCloseSession(id, { stops: true })}
          >
            {t("sessions.menu.stop")}
          </ContextMenuItem>
        )}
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
