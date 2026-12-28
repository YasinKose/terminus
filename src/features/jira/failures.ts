import { useAttentionStore } from "@/features/notifications/attention";
import {
  terminalOf,
  useSessionMemory,
} from "@/features/sessions/sessionMemory";
import { useTerminalStore } from "@/features/terminal/terminalStore";
import type { JiraTarget } from "@/lib/tauri/jira";
import { isOverIn } from "./isOver";
import { issueId, useJiraStore, type JiraFailure } from "./jiraStore";

export function forgetFailure(issue: JiraTarget): void {
  useJiraStore.setState((state) => {
    const { [issueId(issue)]: known, ...failed } = state.failed;
    return known ? { failed } : state;
  });
}

/**
 * Keeps why a start failed, until the next one or until Claude works on the
 * issue after all, in the terminal that has it. That counts also while nobody
 * looks at the issue: what Claude did there is newer than the failure.
 */
export function noteFailure(issue: JiraTarget, failure: JiraFailure): void {
  const id = issueId(issue);
  useJiraStore.setState(({ failed }) => ({
    failed: { ...failed, [id]: failure },
  }));
  const isPast = () => {
    if (useJiraStore.getState().failed[id] !== failure) return true;
    const terminal = terminalOf(useSessionMemory.getState().entries, issue);
    if (terminal === null || isOverIn(terminal)) return false;
    forgetFailure(issue);
    return true;
  };
  if (isPast()) return;
  const look = () => {
    if (isPast()) for (const stop of stops) stop();
  };
  const stops = [
    useTerminalStore.subscribe(look),
    useAttentionStore.subscribe(look),
    useJiraStore.subscribe(look),
  ];
}
