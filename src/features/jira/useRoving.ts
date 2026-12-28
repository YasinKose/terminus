import {
  useLayoutEffect,
  useRef,
  useState,
  type FocusEvent,
  type KeyboardEvent,
} from "react";
import { focusIssue, isIssue, issueElement } from "./places";
import { useJiraStore } from "./jiraStore";

/** Where the user was last, and which issue was open then. */
type Last = { key: string; index: number; selected: string | null };

/**
 * Tab goes to one of the issues, and the arrows from there to the others. The
 * list is one column; the board has several beside each other.
 */
export function useRoving(columns: string[][]) {
  const container = useRef<HTMLDivElement>(null);
  const selected = useJiraStore((s) => s.selected);
  const [last, setLast] = useState<Last | null>(null);
  const keys = columns.flat();

  const isOpenedSince = selected !== null && selected !== last?.selected;
  const wanted = isOpenedSince
    ? [selected, last?.key]
    : [last?.key, selected];
  const stop =
    wanted.find((key) => key && keys.includes(key)) ??
    // Gone, so the one that has taken its place.
    keys[Math.min(last?.index ?? 0, keys.length - 1)] ??
    null;

  // What was opened from elsewhere can be far down, and what was opened here
  // can be behind the pane that has just come.
  useLayoutEffect(() => {
    const issue = container.current?.querySelector("[aria-current='true']");
    issue?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  }, [selected]);

  const onFocus = ({ target }: FocusEvent<HTMLElement>) => {
    const key = isIssue(target) ? target.dataset.issue : undefined;
    if (key) setLast({ key, index: keys.indexOf(key), selected });
  };

  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    const { key, target } = event;
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    if (!(target instanceof HTMLElement) || !isIssue(target)) return;
    // Held down, it would click again and again, and each click can ask Jira.
    if (key === "Enter" && event.repeat) event.preventDefault();
    const from = target.dataset.issue ?? "";
    const column = columns.findIndex((one) => one.includes(from));
    const at = columns[column]?.indexOf(from) ?? -1;
    if (at < 0) return;
    const beside = (step: number) => {
      const next = columns[column + step];
      return next?.[Math.min(at, next.length - 1)];
    };
    const steps: Record<string, () => string | undefined> = {
      ArrowDown: () => columns[column][at + 1],
      ArrowUp: () => columns[column][at - 1],
      ArrowRight: () => beside(1),
      ArrowLeft: () => beside(-1),
      Home: () => columns[column][0],
      End: () => columns[column].at(-1),
    };
    if (!Object.hasOwn(steps, key)) return;
    event.preventDefault();
    const next = steps[key]();
    if (next && container.current) {
      focusIssue(container.current, issueElement(container.current, next));
    }
  };

  return { container, stop, onFocus, onKeyDown };
}
