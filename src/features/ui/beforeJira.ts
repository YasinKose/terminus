import { passKeyboardTo, useOverlays } from "@/components/ui/overlay-mark";
import { whoHasKeyboard } from "@/lib/utils/keyboardPlace";

/**
 * What had the keyboard before Jira came over it, or null when nobody did.
 * Undefined when it does not go back there.
 */
let place: Element | null | undefined;

/** Right before Jira opens. From the palette, what is behind that counts. */
export function noteBeforeJira(): void {
  const { from } = useOverlays.getState();
  place = from ? (from[0] ?? null) : whoHasKeyboard();
  // When the palette closes, the keyboard is not for what was behind it.
  passKeyboardTo(null);
}

/** The user goes somewhere else, and that gets the keyboard. */
export function forgetBeforeJira(): void {
  place = undefined;
}

/** Only once: the next time it can be something else. */
export function takeBeforeJira(): Element | null | undefined {
  const before = place;
  place = undefined;
  return before;
}
