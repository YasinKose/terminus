import type { Snooze } from "@/features/notifications/attention";
import type {
  AttentionReason,
  ProgramActivity,
} from "@/features/notifications/programStatus";
import type { TerminalLeaf } from "@/features/panes/model";
import { parseRoot } from "@/features/panes/parseRoot";
import { collectTerminals } from "@/features/panes/tree";
import type { WorkspaceView } from "@/lib/tauri/contracts";

/** Most urgent first. */
const ORDER: AttentionReason[] = ["blocked", "failed", "notice", "finished"];

export type ListedSession = { leaf: TerminalLeaf; workspace: WorkspaceView };
export type WaitingSession = ListedSession & { reason: AttentionReason };

function everyTerminal(workspaces: WorkspaceView[]): ListedSession[] {
  return workspaces.flatMap((workspace) =>
    collectTerminals(parseRoot(workspace.rootJson)).map((leaf) => ({
      leaf,
      workspace,
    })),
  );
}

/**
 * Every terminal that waits for the user, in all projects: questions before
 * anything else, and of the same kind the one that waits longest.
 */
export function listWaiting(
  workspaces: WorkspaceView[],
  waiting: Record<string, AttentionReason>,
  since: Record<string, number>,
): WaitingSession[] {
  if (Object.keys(waiting).length === 0) return [];
  return everyTerminal(workspaces)
    .flatMap((terminal) => {
      const reason = waiting[terminal.leaf.id];
      return reason ? [{ ...terminal, reason }] : [];
    })
    .sort(
      (a, b) =>
        ORDER.indexOf(a.reason) - ORDER.indexOf(b.reason) ||
        (since[a.leaf.id] ?? 0) - (since[b.leaf.id] ?? 0),
    );
}

export const AGENT_GROUPS = [
  "waiting",
  "finished",
  "working",
  "idle",
  "unknown",
  "snoozed",
] as const;
export type AgentGroup = (typeof AGENT_GROUPS)[number];

/**
 * What every agent does, and which other terminals want something. `agents` are
 * the terminals in which one runs now.
 */
export function listAgents(
  workspaces: WorkspaceView[],
  {
    waiting,
    since,
    snoozed,
    programs,
  }: {
    waiting: Record<string, AttentionReason>;
    since: Record<string, number>;
    snoozed: Record<string, Snooze>;
    programs: Record<string, ProgramActivity>;
  },
  agents: ReadonlySet<string>,
): Record<AgentGroup, ListedSession[]> {
  const groups: Record<AgentGroup, ListedSession[]> = {
    waiting: [],
    finished: [],
    working: [],
    idle: [],
    unknown: [],
    snoozed: [],
  };
  for (const { reason, ...terminal } of listWaiting(
    workspaces,
    waiting,
    since,
  )) {
    groups[reason === "finished" ? "finished" : "waiting"].push(terminal);
  }
  for (const terminal of everyTerminal(workspaces)) {
    const { id } = terminal.leaf;
    if (id in waiting) continue;
    if (id in snoozed) groups.snoozed.push(terminal);
    else if (programs[id]?.state === "working") groups.working.push(terminal);
    else if (id in programs) groups.idle.push(terminal);
    else if (agents.has(id)) groups.unknown.push(terminal);
  }
  const began = ({ leaf }: ListedSession) => programs[leaf.id]?.since ?? 0;
  // One that works for very long may be stuck; of the others the last to end
  // is the one the user most likely comes back to.
  groups.working.sort((a, b) => began(a) - began(b));
  groups.idle.sort((a, b) => began(b) - began(a));
  groups.snoozed.sort(
    (a, b) => snoozed[a.leaf.id]!.until - snoozed[b.leaf.id]!.until,
  );
  return groups;
}
