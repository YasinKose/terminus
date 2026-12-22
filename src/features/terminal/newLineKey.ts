import type { ClipboardKeyEvent } from "./clipboardKeys";

/** What Ctrl+J sends: coding agents add a line, shells still run the command. */
export const NEW_LINE_INPUT = "\n";

export function isNewLineKey(event: ClipboardKeyEvent): boolean {
  return (
    event.key === "Enter" &&
    event.shiftKey &&
    !event.ctrlKey &&
    !event.altKey &&
    !event.metaKey
  );
}
