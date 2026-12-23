import { CaretRightIcon } from "@/components/icons";
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { useShallow } from "zustand/react/shallow";
import { Button } from "@/components/ui/button";
import { runsClaude } from "@/features/claude/resume";
import { useAttentionStore } from "@/features/notifications/attention";
import { useTerminalStore } from "@/features/terminal/terminalStore";
import { useUiStore } from "@/features/ui/uiStore";
import type { WorkspaceView } from "@/lib/tauri/contracts";
import { cn } from "@/lib/utils/cn";
import { SessionRow, type SessionRowProps } from "./SessionRow";
import {
  AGENT_GROUPS,
  listAgents,
  type AgentGroup,
  type ListedSession,
} from "./waitingSessions";

type RowActions = Pick<SessionRowProps, "onMove" | "onRename">;

/** Only what the user has to see is open from the start. */
const isFolded = (group: AgentGroup) =>
  group !== "waiting" && group !== "finished";

/** What every agent does, the ones that wait for the user first. */
export function AgentList({
  workspaces,
  ...actions
}: { workspaces: WorkspaceView[] } & RowActions) {
  const { t } = useTranslation();
  const waiting = useAttentionStore((s) => s.waiting);
  const since = useAttentionStore((s) => s.since);
  const snoozed = useAttentionStore((s) => s.snoozed);
  const programs = useAttentionStore((s) => s.programs);
  const agents = useTerminalStore(
    useShallow((s) =>
      Object.values(s.sessions).flatMap((session) =>
        session.foregroundProcessTitle ? [session.sessionId] : [],
      ),
    ),
  );
  const hasQuestion = useTerminalStore((s) =>
    Object.entries(waiting).some(
      ([id, reason]) => reason === "blocked" && runsClaude(s.sessions[id]),
    ),
  );
  const openQuestions = useUiStore((s) => s.openQuestions);
  const groups = useMemo(
    () =>
      listAgents(
        workspaces,
        { waiting, since, snoozed, programs },
        new Set(agents),
      ),
    [agents, programs, since, snoozed, waiting, workspaces],
  );
  const shown = AGENT_GROUPS.filter((group) => groups[group].length > 0);

  if (shown.length === 0) {
    return (
      <div className="px-4 py-10 text-center text-xs text-muted-foreground">
        <p>{t("sessions.waiting.noAgents")}</p>
      </div>
    );
  }
  return (
    <>
      {hasQuestion ? (
        <Button
          type="button"
          size="sm"
          variant="outline"
          className="mb-2 w-full"
          title={t("agents.description")}
          onClick={() => openQuestions()}
        >
          {t("sessions.waiting.answer")}
        </Button>
      ) : null}
      {shown.every(isFolded) ? (
        <p className="px-2 py-3 text-xs text-muted-foreground">
          {t("sessions.waiting.empty")}
        </p>
      ) : null}
      {shown.map((group) => (
        <Group
          key={group}
          group={group}
          sessions={groups[group]}
          {...actions}
        />
      ))}
    </>
  );
}

function Group({
  group,
  sessions,
  ...actions
}: { group: AgentGroup; sessions: ListedSession[] } & RowActions) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(!isFolded(group));
  const label = t(`sessions.groups.${group}`, { count: sessions.length });

  return (
    <section
      aria-label={label}
      data-testid={`agents-${group}`}
      className={isFolded(group) ? "mb-0.5" : "mb-3"}
    >
      {isFolded(group) ? (
        <h3>
          <button
            type="button"
            data-list-row
            aria-expanded={open}
            className="flex w-full items-center gap-1.5 rounded-md px-2 py-1.5 text-left text-muted-foreground outline-none transition-colors duration-150 hover:bg-accent/60 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
            onClick={() => setOpen(!open)}
          >
            <CaretRightIcon
              aria-hidden
              className={cn(
                "size-3 shrink-0 transition-transform duration-150 motion-reduce:transition-none",
                open && "rotate-90",
              )}
            />
            <span className="truncate text-[11px] font-medium">{label}</span>
          </button>
        </h3>
      ) : (
        <h3 className="truncate px-2 py-1 text-[11px] font-medium text-muted-foreground">
          {label}
        </h3>
      )}
      {open ? (
        <ul>
          {sessions.map(({ leaf, workspace }) => (
            <li key={leaf.id}>
              <SessionRow
                leaf={leaf}
                workspace={workspace}
                view="waiting"
                {...actions}
              />
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}
