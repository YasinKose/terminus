import { getDefaultTerminalRuntimeRegistryIfInitialized } from "./runtime";

/** Gives the keyboard to a terminal, or to the button of a stopped one. */
export function focusTerminal(sessionId: string): void {
  const runtime =
    getDefaultTerminalRuntimeRegistryIfInitialized()?.get(sessionId);
  if (runtime) return runtime.focus();
  [...document.querySelectorAll<HTMLElement>("[data-stopped-terminal]")]
    .find((card) => card.dataset.stoppedTerminal === sessionId)
    ?.querySelector("button")
    ?.focus();
}
