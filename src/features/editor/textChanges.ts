import { Change, diff } from "@codemirror/merge";

type Piece = { from: number; to: number; insert: string };

const isHighSurrogate = (unit: number) => unit >= 0xd800 && unit <= 0xdbff;
const isLowSurrogate = (unit: number) => unit >= 0xdc00 && unit <= 0xdfff;

/** The one piece that differs, never half a character; null for the same text. */
export function changeTo(now: string, next: string): Piece | null {
  if (now === next) return null;
  const shorter = Math.min(now.length, next.length);
  let from = 0;
  while (from < shorter && now.charCodeAt(from) === next.charCodeAt(from)) {
    from += 1;
  }
  if (from > 0 && isHighSurrogate(now.charCodeAt(from - 1))) from -= 1;

  let to = now.length;
  let end = next.length;
  while (
    to > from &&
    end > from &&
    now.charCodeAt(to - 1) === next.charCodeAt(end - 1)
  ) {
    to -= 1;
    end -= 1;
  }
  if (to < now.length && isLowSurrogate(now.charCodeAt(to))) {
    to += 1;
    end += 1;
  }
  return { from, to, insert: next.slice(from, end) };
}

/** Up to here, `diff` finds all differences one by one. */
const FEW_LINES = 1_000;
/**
 * `diff` can need minutes for large texts that repeat themselves, whatever limit
 * it is given. What is longer than this is taken as one piece.
 */
const MAX_LINES = 30_000;
const MAX_LETTERS = 10_000;
/** Of all lines that differ. */
const MAX_LETTERS_IN_ALL = 100_000;
/** How many differences `diff` looks for one by one. */
const LINE_LIMIT = { scanLimit: 2_000 };
const LETTER_LIMIT = { scanLimit: 500 };

const isInside = (text: string, at: number) =>
  isHighSurrogate(text.charCodeAt(at - 1)) && isLowSurrogate(text.charCodeAt(at));

/** Within lines that differ. */
function lettersBetween(a: string, b: string): readonly Change[] {
  const found = diff(a, b, LETTER_LIMIT);
  const isWhole = found.every(
    ({ fromA, toA, fromB, toB }) =>
      !isInside(a, fromA) &&
      !isInside(a, toA) &&
      !isInside(b, fromB) &&
      !isInside(b, toB),
  );
  return isWhole ? found : [new Change(0, a.length, 0, b.length)];
}

const splitLines = (text: string): string[] =>
  text.match(/[^\n]*\n|[^\n]+/g) ?? [];

/** Where each line begins, and where the last one ends. */
function startsOf(lines: string[], from: number): number[] {
  const starts = [from];
  for (const line of lines) starts.push((from += line.length));
  return starts;
}

/** Gives each line a letter, the same for the same line. */
function nameLines(names: Map<string, number>, lines: string[]): string {
  const letters = lines.map((line) => {
    let name = names.get(line);
    if (name === undefined) names.set(line, (name = names.size));
    // Without the halves of characters. There is room for twice MAX_LINES.
    return String.fromCharCode(name < 0xd800 ? name : name + 0x800);
  });
  return letters.join("");
}

/** Where each line is that is there only once. */
function singleLines(lines: string[]): Map<string, number> {
  const places = new Map<string, number>();
  lines.forEach((line, at) => places.set(line, places.has(line) ? -1 : at));
  return places;
}

type Pair = { atA: number; atB: number; before: Pair | undefined };

/** The most lines that both have once and in the same order. */
function commonLines(a: string[], b: string[]): Pair[] {
  const [inA, inB] = [singleLines(a), singleLines(b)];
  /** For each number of lines, the row of so many that ends first in `b`. */
  const rows: Pair[] = [];
  a.forEach((line, atA) => {
    const atB = inB.get(line) ?? -1;
    if (atB < 0 || inA.get(line) !== atA) return;
    let [low, high] = [0, rows.length];
    while (low < high) {
      const middle = (low + high) >> 1;
      if (rows[middle]!.atB < atB) low = middle + 1;
      else high = middle;
    }
    rows[low] = { atA, atB, before: rows[low - 1] };
  });
  const found: Pair[] = [];
  for (let pair = rows.at(-1); pair; pair = pair.before) found.push(pair);
  return found.reverse();
}

/** Counted in lines. */
function lineChanges(a: string[], b: string[]): readonly Change[] {
  const count = Math.max(a.length, b.length);
  if (count > MAX_LINES) return [new Change(0, a.length, 0, b.length)];
  const names = new Map<string, number>();
  return diff(nameLines(names, a), nameLines(names, b), LINE_LIMIT);
}

/** Many lines are compared between those that both have in any case. */
function manyLineChanges(a: string[], b: string[]): readonly Change[] {
  if (Math.max(a.length, b.length) <= FEW_LINES) return lineChanges(a, b);
  const changes: Change[] = [];
  let [atA, atB] = [0, 0];
  const compareTo = (endA: number, endB: number) => {
    if (atA === endA && atB === endB) return;
    const found = lineChanges(a.slice(atA, endA), b.slice(atB, endB));
    for (const { fromA, toA, fromB, toB } of found) {
      changes.push(
        new Change(atA + fromA, atA + toA, atB + fromB, atB + toB),
      );
    }
  };
  for (const common of commonLines(a, b)) {
    compareTo(common.atA, common.atB);
    [atA, atB] = [common.atA + 1, common.atB + 1];
  }
  compareTo(a.length, b.length);
  return changes;
}

/**
 * Where two texts differ, first by lines and then within them. Quick also for
 * large texts, whose differences are only as exact as there is time for.
 */
export function differencesOf(a: string, b: string): Change[] {
  const whole = changeTo(a, b);
  if (!whole) return [];
  // The lines around it: before and after them, the texts are the same.
  const from = whole.from && a.lastIndexOf("\n", whole.from - 1) + 1;
  const lineEnd = a.indexOf("\n", whole.to);
  const same = lineEnd < 0 ? 0 : a.length - lineEnd - 1;

  const linesA = splitLines(a.slice(from, a.length - same));
  const linesB = splitLines(b.slice(from, b.length - same));
  const [startsA, startsB] = [startsOf(linesA, from), startsOf(linesB, from)];
  let lettersLeft = MAX_LETTERS_IN_ALL;
  return manyLineChanges(linesA, linesB).flatMap((lines) => {
    const [fromA, toA] = [startsA[lines.fromA]!, startsA[lines.toA]!];
    const [fromB, toB] = [startsB[lines.fromB]!, startsB[lines.toB]!];
    const letters = Math.max(toA - fromA, toB - fromB);
    lettersLeft -= letters;
    if (
      fromA === toA ||
      fromB === toB ||
      letters > MAX_LETTERS ||
      lettersLeft < 0
    ) {
      return [new Change(fromA, toA, fromB, toB)];
    }
    return lettersBetween(a.slice(fromA, toA), b.slice(fromB, toB)).map(
      (change) =>
        new Change(
          fromA + change.fromA,
          fromA + change.toA,
          fromB + change.fromB,
          fromB + change.toB,
        ),
    );
  });
}

/** All that differs, so that what is between the changes keeps its place. */
export function changesTo(now: string, next: string): Piece[] {
  return differencesOf(now, next).map(({ fromA, toA, fromB, toB }) => {
    const insert = next.slice(fromB, toB);
    // Whoever is at the begin of a line stays there when others come before it.
    const isBeforeLine =
      fromA === toA && now[fromA - 1] === "\n" && insert.endsWith("\n");
    return isBeforeLine
      ? { from: fromA - 1, to: fromA - 1, insert: `\n${insert.slice(0, -1)}` }
      : { from: fromA, to: toA, insert };
  });
}
