import type { Terminal } from "@xterm/xterm";
import { keyFinder } from "@/features/jira/issueKeys";
import { foldCase } from "@/lib/utils/foldCase";

/** A place in the output. Lines move as output comes, so it keeps the text. */
export type TextMatch = {
  line: string;
  start: number;
  length: number;
  row: number;
};

export type TextFindings = {
  /** How many lines have it. */
  count: number;
  /** The newest ones first. */
  matches: TextMatch[];
  /** A program draws on the whole screen, so older output is not here. */
  wholeScreen: boolean;
};

/** The size of a terminal that is shown again changes a little later. */
const SETTLE_MS = 1000;

/** What comes up in the output now, not what was there long ago. */
const COUNTED_ROWS = 3000;

/** Goes through the lines of the last `rows` rows, the newest first. */
function eachLine(
  term: Terminal,
  rows: number,
  visit: (line: string, row: number) => void,
): void {
  const buffer = term.buffer.active;
  const first = Math.max(0, buffer.length - rows);
  let below = "";
  for (let row = buffer.length - 1; row >= first; row -= 1) {
    const cells = buffer.getLine(row);
    if (!cells) continue;
    // The end of a row is only empty when the line ends there.
    const line = cells.translateToString(below === "") + below;
    if (cells.isWrapped) {
      below = line;
      continue;
    }
    below = "";
    visit(line, row);
  }
  // The line that goes on above the oldest of these rows.
  if (below) visit(below, first);
}

/** The lines that have `text`, whatever its case. */
export function findText(
  term: Terminal,
  text: string,
  limit: number,
): TextFindings {
  const wanted = foldCase(text);
  const matches: TextMatch[] = [];
  let count = 0;
  eachLine(term, Infinity, (line, row) => {
    const start = foldCase(line).indexOf(wanted);
    if (start < 0) return;
    count += 1;
    if (matches.length < limit) {
      matches.push({ line, start, length: text.length, row });
    }
  });
  const wholeScreen = term.buffer.active.type === "alternate";
  return { count, matches, wholeScreen };
}

/** How many of the newest lines have each of the words, whatever their case. */
export function countWords(term: Terminal, words: string[]): number[] {
  const wanted = words.map(foldCase);
  const counts = words.map(() => 0);
  if (words.length === 0) return counts;
  eachLine(term, COUNTED_ROWS, (line) => {
    // File names on a Mac can have their accents as separate characters.
    const folded = foldCase(line.normalize("NFC"));
    wanted.forEach((word, index) => {
      if (folded.includes(word)) counts[index]! += 1;
    });
  });
  return counts;
}

/**
 * The issues of these projects in the newest lines, the newest one first, and how
 * many lines have each of them.
 */
export function collectKeys(
  term: Terminal,
  codes: readonly string[],
): { key: string; lines: number }[] {
  const lines = new Map<string, number>();
  if (codes.length === 0) return [];
  const find = keyFinder(codes);
  eachLine(term, COUNTED_ROWS, (line) => {
    for (const key of new Set(find(line))) {
      lines.set(key, (lines.get(key) ?? 0) + 1);
    }
  });
  return Array.from(lines, ([key, count]) => ({ key, lines: count }));
}

/** Selects a match and brings it into view. */
export function revealText(term: Terminal, match: TextMatch): void {
  const show = () => {
    const buffer = term.buffer.active;
    let nearest: number | null = null;
    const isNearer = (row: number) =>
      nearest === null ||
      Math.abs(row - match.row) < Math.abs(nearest - match.row);
    for (let row = 0; row < buffer.length; row += 1) {
      if (buffer.getLine(row)?.isWrapped || !isNearer(row)) continue;
      if (textFrom(term, row) === match.line) nearest = row;
    }
    if (nearest === null) return;
    const start = cellOf(term, nearest, match.start);
    const last = cellOf(term, nearest, match.start + match.length - 1);
    term.select(
      start.x,
      start.y,
      (last.y - start.y) * term.cols + last.x + last.width - start.x,
    );
    term.scrollToLine(Math.max(0, start.y - Math.floor(term.rows / 2)));
  };
  show();
  // xterm itself takes the selection away right after it tells the new size.
  const resized = term.onResize(() => queueMicrotask(show));
  setTimeout(() => resized.dispose(), SETTLE_MS);
}

/** The text of one row; its end is only empty when the line ends there. */
function rowText(term: Terminal, row: number) {
  const buffer = term.buffer.active;
  const goesOn = buffer.getLine(row + 1)?.isWrapped === true;
  return { goesOn, text: buffer.getLine(row)?.translateToString(!goesOn) ?? "" };
}

/** The text of the line that begins at `row`. */
function textFrom(term: Terminal, row: number): string {
  let line = "";
  for (let y = row; ; y += 1) {
    const { goesOn, text } = rowText(term, y);
    line += text;
    if (!goesOn) return line;
  }
}

/** The cell with the character at `offset` of the line that begins at `row`. */
function cellOf(term: Terminal, row: number, offset: number) {
  let left = offset;
  let y = row;
  for (;;) {
    const { goesOn, text } = rowText(term, y);
    if (left < text.length || !goesOn) break;
    left -= text.length;
    y += 1;
  }
  const line = term.buffer.active.getLine(y);
  let x = 0;
  for (; x < term.cols; x += 1) {
    const cell = line?.getCell(x);
    // The second half of a wide character has no text of its own.
    if (cell?.getWidth() === 0) continue;
    const { length } = cell?.getChars() || " ";
    if (left < length) return { x, y, width: cell?.getWidth() ?? 1 };
    left -= length;
  }
  return { x, y, width: 1 };
}
