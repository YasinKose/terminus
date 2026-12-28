/** Inputs without text have no menu of their own either. */
const TEXT_FIELDS =
  'textarea, input:not([type="checkbox"], [type="radio"], [type="range"], [type="button"], [type="submit"])';

function isInTextField(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  if (target.matches(TEXT_FIELDS)) return true;
  // The nearest one counts: what is folded in the code cannot be changed.
  const nearest = target.closest("[contenteditable]");
  return nearest !== null && nearest.getAttribute("contenteditable") !== "false";
}

function isOnSelectedText({ clientX: x, clientY: y }: MouseEvent): boolean {
  const selection = window.getSelection();
  if (!selection || selection.isCollapsed) return false;
  const boxes = [...selection.getRangeAt(0).getClientRects()];
  return boxes.some(
    ({ left, right, top, bottom }) =>
      left <= x && x <= right && top <= y && y <= bottom,
  );
}

/**
 * The menu of the web view has "Reload". That starts the page anew: text that is
 * not saved would be gone without a question. So it only comes where it has
 * something else to offer: in fields, and on selected text.
 */
export function preventWebViewMenu(event: MouseEvent): void {
  if (isInTextField(event.target) || isOnSelectedText(event)) return;
  event.preventDefault();
}

/**
 * For the whole page. Gives a function that ends it. Listens last: our own menus
 * do not open for what somebody has prevented before them.
 */
export function keepWebViewMenuAway(): () => void {
  window.addEventListener("contextmenu", preventWebViewMenu);
  return () => window.removeEventListener("contextmenu", preventWebViewMenu);
}
