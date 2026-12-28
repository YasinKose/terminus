import {
  terminalOf,
  useSessionMemory,
} from "@/features/sessions/sessionMemory";
import { useWorkspaceStore } from "@/features/workspaces/workspaceStore";
import {
  issueId,
  useJiraStore,
  type JiraFailure,
  type JiraStart,
} from "./jiraStore";
import { isGone } from "./launch";

/** What Claude does for an issue of the connected site, as far as Terminus knows. */
export function useIssueWork(key: string): {
  /** The terminal that has the issue. */
  terminal: string | null;
  /** Claude is just being started with it, perhaps in place of that one. */
  start: JiraStart | null;
  /** Why the last start failed. */
  failure: JiraFailure | null;
} {
  const site = useJiraStore((s) => s.context?.site ?? "");
  const id = issueId({ site, key });
  const start = useJiraStore((s) => s.starting[id] ?? null);
  const failure = useJiraStore((s) => s.failed[id] ?? null);
  const isOver = useWorkspaceStore(
    (s) => start !== null && isGone(start, s.workspaces),
  );
  const terminal = useSessionMemory((s) => terminalOf(s.entries, { site, key }));
  return { terminal, start: isOver ? null : start, failure };
}
