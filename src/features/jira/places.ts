import { useOverlays } from "@/components/ui/overlay-mark";
import { isComposing } from "@/lib/utils/isComposing";
import { detectDesktopPlatform } from "@/platform/detection";

/** Where the keyboard can be in the Jira view. */
const ISSUE = "[data-issue]";
const FIELD = "input, textarea, select, [contenteditable='true']";

/** The view with its place, also while something else is drawn there. */
export const isInJira = (element: Element | null): boolean =>
  Boolean(element?.closest("[data-jira-area]"));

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

/** Whether a key alone is for the view, as `isShortcutForView` with modifiers. */
export const isForView = (view: Element, event: KeyboardEvent): boolean =>
  !event.metaKey &&
  !event.ctrlKey &&
  !event.altKey &&
  isShortcutForView(view, event);

/**
 * Whether a key is for the view. When nothing in it has the keyboard, that is
 * something around it, which gets the key then.
 */
export function isShortcutForView(
  view: Element,
  event: KeyboardEvent,
): boolean {
  const { target } = event;
  const { open, isNavigating } = useOverlays.getState();
  if (!(target instanceof Element)) return false;
  // While a terminal is looked at in its place.
  if (view.closest("[inert]")) return false;
  if (event.defaultPrevented || isComposing(event)) return false;
  // Behind a dialog or a menu, or while the user goes through the terminals.
  if (open > 0 || isNavigating) return false;
  return target.contains(view) || view.contains(target);
}

/** What gives the open issue to Claude, or copies the text for that. */
export const giveKeys = (): string =>
  detectDesktopPlatform() === "macos" ? "⌘↵" : "Ctrl+↵";

/**
 * Whether these keys are for the box of an issue at this place: in the box, at
 * the row of the issue, and where nothing else has a use for them. Never at the
 * question of a card, which is about another issue or something else.
 */
export function isForBox(at: Element, issueKey: string | null): boolean {
  if (at.closest("[data-jira-question]")) return false;
  const control = at.closest<HTMLElement>("a, button, input, textarea");
  if (!control || control.closest("[data-jira-box]")) return true;
  return issueKey !== null && control.dataset.issue === issueKey;
}

/** Nobody has the keyboard, or only what is behind something and loses it. */
export function isKeyboardFree(): boolean {
  const now = document.activeElement;
  return !now || now.matches("body, main") || now.closest("[inert]") !== null;
}

/** The place of the view, also while it is still loaded or could not be drawn. */
const findJira = () =>
  document.querySelector<HTMLElement>("[data-jira]") ??
  document.querySelector<HTMLElement>("[data-jira-area]");

/** After a dialog or menu: where the user was in the view, if that is there. */
export function focusJira(was: Element | undefined): void {
  const view = findJira();
  if (!view) return;
  if (was instanceof HTMLElement && was !== view && view.contains(was)) {
    was.focus({ preventScroll: true });
  } else focusIssue(view, issueElement(view));
}
