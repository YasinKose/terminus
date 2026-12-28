/** Where the keyboard can be in the Jira view. */
const ISSUE = "[data-issue]";
const FIELD = "input, textarea, select, [contenteditable='true']";

export const isInField = (target: Element) => target.closest(FIELD) !== null;

export const isIssue = (element: Element | null) =>
  element?.matches(ISSUE) ?? false;

const issuesIn = (view: Element) => [
  ...view.querySelectorAll<HTMLElement>(ISSUE),
];

export const firstIssue = (view: Element): HTMLElement | null =>
  issuesIn(view)[0] ?? null;

/** Of a key, or the one that Tab would go to. */
export function issueElement(
  view: Element,
  key?: string | null,
): HTMLElement | null {
  const issues = issuesIn(view);
  return (
    issues.find(({ dataset }) => key && dataset.issue === key) ??
    issues.find(({ tabIndex }) => tabIndex === 0) ??
    null
  );
}

/** Gives the keyboard to an issue, or to the view when there is none. */
export function focusIssue(view: Element, issue: HTMLElement | null): void {
  if (!issue) {
    if (view instanceof HTMLElement) view.focus({ preventScroll: true });
    return;
  }
  // By itself, WebKit would bring it to the middle.
  issue.focus({ preventScroll: true });
  issue.scrollIntoView?.({ block: "nearest", inline: "nearest" });
}
