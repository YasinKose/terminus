import type { IMarker, Terminal } from "@xterm/xterm";

/** Lines that stay in view above the one that is gone to. */
const LINES_ABOVE = 1;

/** Reports of the terminal itself, such as its focus: nobody typed them. */
const REPORT =
  // eslint-disable-next-line no-control-regex
  /^\x1b(?:\[(?:[IO]$|[?>=]?[\d;]*[Rcntu]$|\??[\d;]*\$y$|[<M])|[P\]_])/;

export type CommandMarks = {
  /**
   * Shows the one above or below the top of the screen. False while a program
   * draws on the whole screen, as nothing is kept of it.
   */
  goTo: (direction: "previous" | "next") => boolean;
  dispose: () => void;
};

/**
 * Remembers the lines where the user entered something. That needs no help of
 * the shell and works for the questions to a coding agent too.
 */
export function createCommandMarks(term: Terminal): CommandMarks {
  let marks: IMarker[] = [];
  let typed = false;

  const add = () => {
    const buffer = term.buffer.active;
    if (buffer.type === "alternate") return;
    const cursor = buffer.baseY + buffer.cursorY;
    let line = cursor;
    while (line > 0 && buffer.getLine(line)?.isWrapped) line -= 1;
    marks = marks.filter((mark) => !mark.isDisposed);
    if (marks.some((mark) => mark.line === line)) return;
    marks.push(term.registerMarker(line - cursor));
  };

  const input = term.onData((data) => {
    if (REPORT.test(data)) return;
    if (data.endsWith("\r") && !data.startsWith("\x1b")) {
      if (typed || data.length > 1) add();
      typed = false;
    } else {
      // Ctrl+C takes back what was typed.
      typed = data !== "\x03";
    }
  });

  return {
    goTo(direction) {
      const buffer = term.buffer.active;
      if (buffer.type === "alternate") return false;
      const top = buffer.viewportY + LINES_ABOVE;
      const lines = marks
        .filter((mark) => !mark.isDisposed)
        .map((mark) => mark.line)
        .sort((a, b) => a - b);
      const line =
        direction === "previous"
          ? lines.filter((at) => at < top).at(-1)
          : lines.find((at) => at > top);
      if (line !== undefined) term.scrollToLine(Math.max(0, line - LINES_ABOVE));
      else if (direction === "next") term.scrollToBottom();
      return true;
    },
    dispose: () => input.dispose(),
  };
}
