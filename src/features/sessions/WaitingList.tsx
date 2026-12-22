import { BellOff } from "lucide-react";
import { useTranslation } from "react-i18next";
import { useAttentionStore } from "@/features/notifications/attention";
import type { ProjectRecord, WorkspaceView } from "@/lib/tauri/contracts";
import { SessionRow, type SessionRowProps } from "./SessionRow";
import { listWaiting, type WaitingSession } from "./waitingSessions";

/** Every terminal that waits for the user, project by project. */
export function WaitingList({
  projects,
  workspaces,
  onMove,
  onRename,
}: {
  projects: ProjectRecord[];
  workspaces: WorkspaceView[];
} & Pick<SessionRowProps, "onMove" | "onRename">) {
  const { t } = useTranslation();
  const waiting = useAttentionStore((s) => s.waiting);
  const groups = new Map<string, WaitingSession[]>();
  for (const item of listWaiting(workspaces, waiting)) {
    const { projectId } = item.workspace;
    groups.set(projectId, [...(groups.get(projectId) ?? []), item]);
  }

  if (groups.size === 0) {
    return (
      <div className="flex flex-col items-center gap-2 px-4 py-10 text-center text-xs text-muted-foreground">
        <BellOff aria-hidden className="size-4" />
        <p>{t("sessions.waiting.empty")}</p>
      </div>
    );
  }
  return [...groups].map(([projectId, items]) => {
    const name =
      projects.find(({ id }) => id === projectId)?.displayName ?? "";
    return (
      <section key={projectId} aria-label={name} className="mb-3">
        <h3 className="truncate px-2 py-1 text-[11px] font-medium text-muted-foreground">
          {name}
        </h3>
        <ul>
          {items.map(({ leaf, workspace }) => (
            <li key={leaf.id}>
              <SessionRow
                leaf={leaf}
                workspace={workspace}
                view="waiting"
                onMove={onMove}
                onRename={onRename}
              />
            </li>
          ))}
        </ul>
      </section>
    );
  });
}
