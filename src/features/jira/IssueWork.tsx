import type { JiraStart } from "./jiraStore";
import { LinkedTerminal, StartingTerminal } from "./LinkedTerminal";

/** In a row or on a card, the terminal of the issue if there is one. */
export function IssueWork({
  terminal,
  start,
  isStop,
  className,
}: {
  terminal: string | null;
  start: JiraStart | null;
  /** Tab goes from the issue to this one. */
  isStop: boolean;
  className?: string;
}) {
  if (!start && !terminal) return null;
  return (
    <div className={className}>
      {start ? (
        <StartingTerminal start={start} compact isStop={isStop} />
      ) : terminal ? (
        <LinkedTerminal sessionId={terminal} compact isStop={isStop} />
      ) : null}
    </div>
  );
}
