/** A part of a line that may name a file. */
export type FilePath = {
  path: string;
  line?: number;
  column?: number;
  start: number;
  end: number;
};

const MAX_PATH_LENGTH = 1024;
const MAX_PATHS = 64;

/** Text in quotes can have spaces, anything else ends there. */
const QUOTED = /(["'`])((?:(?!\1).){2,1024})\1/gu;
const WORD = /[^\s"'`<>|│]+/gu;
/** Also cut out of `Update(src/pay.ts)` and `--file=src/pay.ts`. */
const PART = /[^\s"'`<>|│()[\]{},;=]+/gu;
/** `pay.ts:12`, `pay.ts:12:5`, `pay.ts:12-20` and `pay.ts(12,5)`. */
const PLACE =
  /^(.+?)(?::(\d{1,7})(?::(\d{1,5}))?(?:-\d+)?|\((\d{1,7}),(\d{1,5})\))$/u;
const BEFORE = /^[([{@]+/u;
const AFTER = /[)\]},.;:!?…]+$/u;

function looksLikePath(text: string): boolean {
  if (text.length > MAX_PATH_LENGTH || text.includes("://")) return false;
  return (
    /[^/\\][/\\]|[/\\][^/\\]/u.test(text) ||
    /^[^.].*\.[\p{L}_][\p{L}\p{N}_-]{0,15}$/u.test(text) ||
    /^\.[\p{L}][\p{L}\p{N}._-]+$/u.test(text)
  );
}

/** Everything in a line that may name a file; whether it does is not known. */
export function findPaths(line: string): FilePath[] {
  const found = new Map<string, FilePath>();
  const add = (text: string, at: number) => {
    const place = PLACE.exec(text);
    const path = place?.[1] ?? text;
    if (found.size >= MAX_PATHS || !looksLikePath(path)) return;
    const start = at;
    const end = at + text.length;
    const number = (value?: string) => (value ? Number(value) : undefined);
    found.set(`${start}:${end}`, {
      path,
      line: number(place?.[2] ?? place?.[4]),
      column: number(place?.[3] ?? place?.[5]),
      start,
      end,
    });
  };
  const addTrimmed = (text: string, at: number) => {
    const skipped = BEFORE.exec(text)?.[0].length ?? 0;
    const inner = text.slice(skipped);
    // "pay.ts(12,5)" is a whole one and `(pay.ts)` is not.
    const whole = inner.replace(/[:,.;]+$/u, "");
    if (PLACE.test(whole)) add(whole, at + skipped);
    add(inner.replace(AFTER, ""), at + skipped);
  };

  for (const match of line.matchAll(QUOTED)) add(match[2]!, match.index + 1);
  for (const match of line.matchAll(WORD)) {
    // Parts of web addresses are no files.
    if (match[0].includes("://")) continue;
    addTrimmed(match[0], match.index);
    for (const part of match[0].matchAll(PART)) {
      addTrimmed(part[0], match.index + part.index);
    }
  }
  return [...found.values()];
}

/** Of paths that overlap, the longest one. */
export function withoutOverlaps(paths: FilePath[]): FilePath[] {
  const kept: FilePath[] = [];
  for (const path of [...paths].sort(
    (a, b) => b.end - b.start - (a.end - a.start),
  )) {
    if (kept.every((other) => path.end <= other.start || path.start >= other.end)) {
      kept.push(path);
    }
  }
  return kept.sort((a, b) => a.start - b.start);
}
