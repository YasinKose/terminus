/** The browser reports a click after the button is let go over the same place. */
export function swallowClick(): void {
  const swallow = (event: MouseEvent) => {
    event.preventDefault();
    event.stopPropagation();
  };
  window.addEventListener("click", swallow, { capture: true, once: true });
  setTimeout(() => window.removeEventListener("click", swallow, true), 0);
}

/** After any of these, a click belongs to another press. */
const ENDS = ["pointerup", "pointercancel", "pointerdown"] as const;

/** For a drag that has ended while its button is still down. */
export function swallowClickOf(pointerId: number): void {
  const letGo = (end: PointerEvent) => {
    if (end.pointerId !== pointerId) return;
    for (const type of ENDS) window.removeEventListener(type, letGo, true);
    if (end.type === "pointerup") swallowClick();
  };
  for (const type of ENDS) window.addEventListener(type, letGo, true);
}
