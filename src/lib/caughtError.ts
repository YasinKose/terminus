import type { ErrorInfo } from "react";

/** How a line begins that names a place in the code, in Chromium. */
const CHROMIUM_PLACE = /^\s+at \S/;
/** The same there or in WebKit. */
const PLACE = /^\s+at \S|^[^\s@]*@\S/;

function placesIn({ message, stack = "" }: Error): string[] {
  // Chromium writes the kind of the error and its message before them.
  const start = message ? stack.indexOf(`: ${message}`) : -1;
  if (start > 0 && !stack.slice(0, start).includes("\n")) {
    // The message can have been longer, so what follows can be more of it: the
    // rest of its line always is.
    const rest = stack.slice(start + 2 + message.length).split("\n").slice(1);
    return rest.filter((line) => CHROMIUM_PLACE.test(line));
  }
  const lines = stack.split("\n");
  // Another message than now: any of the lines can be one of its own.
  const isKnown = PLACE.test(lines[0]) || /^\w*$/.test(lines[0]);
  return isKnown ? lines.filter((line) => PLACE.test(line)) : [];
}

/**
 * For an error that a part of the window has caught while it was drawn. React
 * would write down its message as well, and that can hold what somebody wrote in
 * an issue. Where it happened holds nothing of that.
 */
export function logCaughtError(
  error: unknown,
  { componentStack }: Pick<ErrorInfo, "componentStack">,
): void {
  const isError = error instanceof Error;
  console.error(
    `A part of the window could not be drawn: ${isError ? error.name : typeof error}`,
    isError ? placesIn(error).join("\n") : "",
    componentStack ?? "",
  );
}
