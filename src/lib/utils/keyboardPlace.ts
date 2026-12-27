/** The part in the middle gets it when a click beside everything lands there. */
const NOBODY = "body, main";

let last: HTMLElement | null = null;

document.addEventListener(
  "focusin",
  ({ target }) => {
    if (target instanceof HTMLElement && !target.matches(NOBODY)) last = target;
  },
  true,
);

/** For a click that means a place, and gives the keyboard to nobody there. */
export function noteKeyboard(place: HTMLElement): void {
  last = place;
}

/**
 * What has the keyboard or, when nobody does, what had it last: in WebKit, a
 * click on a button takes it away and gives it to nobody. Null when that is
 * gone.
 */
export function whoHasKeyboard(): HTMLElement | null {
  const now = document.activeElement;
  if (now instanceof HTMLElement && !now.matches(NOBODY)) return now;
  return last?.isConnected ? last : null;
}

/** What had it last and is gone, as long as nothing else has got it since. */
export function whoLostKeyboard(): HTMLElement | null {
  return whoHasKeyboard() === null ? last : null;
}
