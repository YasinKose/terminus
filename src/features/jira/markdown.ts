/**
 * The texts of Jira, as Rust writes them for this page and for Claude. That is
 * a small part of Markdown, and everything else in it is text: there is no HTML
 * and no picture that could be drawn.
 */
export type Inline =
  | string
  | { kind: "break" }
  | { kind: "code"; text: string }
  | { kind: "bold"; children: Inline[] }
  | { kind: "link"; url: string; children: Inline[] };

export type Block =
  | { kind: "heading"; level: number; children: Inline[] }
  | { kind: "paragraph"; children: Inline[] }
  /** The language can be empty. */
  | { kind: "code"; language: string; text: string }
  /** `start` is the first number, null for a list without numbers. */
  | { kind: "list"; start: number | null; items: Block[][] }
  /** A row can have more or fewer cells than the head. */
  | { kind: "table"; head: Inline[][]; rows: Inline[][][] }
  | { kind: "rule" }
  /** Here is something that only Jira can show. */
  | { kind: "unsupported" };

/** Alone in its line. Rust escapes the brackets of someone who writes that. */
export const UNSUPPORTED = "[[jira:unsupported]]";
const HEADING = /^(#{1,6}) +(.*)$/s;
const FENCE = /^(`{3,})([^`]*)$/;
const ITEM = /^(?:[-*+]|(\d{1,9})\.)(?: +|$)/;
const RULE = "---";
const ROW = /^\|.*\|\s*$/s;
/** The second line of a table, which says that it is one. */
const BELOW_HEAD = /^\|(?: *:?-+:? *\|)+\s*$/;
/** Between two cells. One with a backslash is a part of the words. */
const CELL_END = /(?<!\\)\|/;

const PLAIN = /[^\\\n`*[\]]+/y;
const PUNCTUATION = /[!-/:-@[-`{-~]/;
/** From the bracket that ends its words. The address can hold pairs of `()`. */
const LINK_END = /\]\(((?:\\[!-/:-@[-`{-~]|[^\s()\\]|\([^\s()\\]*\))+)\)/y;
const WEB_URL = /^https?:\/\/[^/?#]/i;

/**
 * So many lists can be in each other. Drawing thousands of them would take the
 * whole window down, and a line of a few KB can ask for that.
 */
const MAX_DEPTH = 20;

export function parseMarkdown(text: string): Block[] {
  return parseBlocks(text.replace(/\r\n?/g, "\n").split("\n"), 0);
}

const isBlank = (line: string) => line.trim() === "";

/** The words of its cells, without the bars at both ends. */
const cellsOf = (row: string) =>
  row.trimEnd().slice(1, -1).split(CELL_END).map(inCell);

const inCell = (words: string) => words.trim().replaceAll("\\|", "|");

function beginsTable(line: string, next = ""): boolean {
  if (!ROW.test(line) || !BELOW_HEAD.test(next)) return false;
  return cellsOf(line).length === cellsOf(next).length;
}

const beginsBlock = (line: string) =>
  line.trim() === UNSUPPORTED ||
  line.trimEnd() === RULE ||
  [HEADING, FENCE, ITEM].some((pattern) => pattern.test(line));

function parseBlocks(lines: string[], depth: number): Block[] {
  const blocks: Block[] = [];
  let at = 0;
  /** The lines from here to the first one that does not belong to it. */
  const take = (belongs: (line: string) => boolean): string[] => {
    const from = at;
    while (at < lines.length && belongs(lines[at])) at += 1;
    return lines.slice(from, at);
  };

  while (at < lines.length) {
    const line = lines[at];
    const [, fence, language = ""] = FENCE.exec(line) ?? [];
    const heading = HEADING.exec(line);
    if (isBlank(line)) {
      at += 1;
    } else if (fence) {
      at += 1;
      const end = new RegExp(`^\`{${fence.length},}\\s*$`);
      const code = take((next) => !end.test(next));
      at += 1;
      const text = code.join("\n");
      blocks.push({ kind: "code", language: language.trim(), text });
    } else if (line.trim() === UNSUPPORTED) {
      at += 1;
      // One note is enough for several pictures below each other.
      if (blocks.at(-1)?.kind !== "unsupported") {
        blocks.push({ kind: "unsupported" });
      }
    } else if (heading) {
      at += 1;
      blocks.push({
        kind: "heading",
        level: heading[1].length,
        children: parseInline(heading[2].trimEnd()),
      });
    } else if (line.trimEnd() === RULE) {
      at += 1;
      blocks.push({ kind: "rule" });
    } else if (beginsTable(line, lines[at + 1])) {
      at += 2;
      const rows = take((next) => ROW.test(next));
      const [head, ...others] = [line, ...rows].map((row) =>
        cellsOf(row).map(parseInline),
      );
      blocks.push({ kind: "table", head, rows: others });
    } else if (depth < MAX_DEPTH && ITEM.test(line)) {
      const number = ITEM.exec(line)?.[1];
      const items: Block[][] = [];
      let expected = Number(number);
      while (at < lines.length) {
        const item = ITEM.exec(lines[at]);
        if (!item || (item[1] === undefined) !== (number === undefined)) break;
        // Another list right after it: its numbers are drawn as they are.
        if (number !== undefined && Number(item[1]) !== expected) break;
        expected += 1;
        const first = lines[at].slice(item[0].length);
        at += 1;
        // What else is in it stands below its first word.
        const indent = " ".repeat(item[0].length);
        const others = take((next) => isBlank(next) || next.startsWith(indent));
        const inside = [first, ...others.map((o) => o.slice(indent.length))];
        items.push(parseBlocks(inside, depth + 1));
      }
      const start = number === undefined ? null : Number(number);
      blocks.push({ kind: "list", start, items });
    } else {
      at += 1;
      const others = take((next) => !isBlank(next) && !beginsBlock(next));
      const text = [line, ...others].map((one) => one.trimStart()).join("\n");
      blocks.push({ kind: "paragraph", children: parseInline(text.trimEnd()) });
    }
  }
  return blocks;
}

/** Begun, but not finished yet. The first one has all the others in it. */
type Open = { mark: "" | "**" | "["; children: Inline[] };

/**
 * Bold and links can be in each other, but none in one of its own kind, so this
 * is never deeper than two. What is never finished is not read again; only the
 * end of code is looked for once for each number of marks.
 */
export function parseInline(text: string): Inline[] {
  const root: Open = { mark: "", children: [] };
  let open = [root];

  const add = (part: Inline) => {
    const { children } = open.at(-1) ?? root;
    const last = children.at(-1);
    if (typeof part !== "string") children.push(part);
    else if (typeof last === "string") {
      children[children.length - 1] = last + part;
    } else if (part) children.push(part);
  };
  /** Ends the last one with this mark, and gives what is in it. */
  const end = (mark: Open["mark"]): Inline[] | null => {
    const index = open.map((one) => one.mark).lastIndexOf(mark);
    if (index < 0) return null;
    const [ended, ...unfinished] = open.slice(index);
    open = [...open.slice(0, index), ended];
    // Their marks were only text.
    for (const one of unfinished) [one.mark, ...one.children].forEach(add);
    open = open.slice(0, index);
    return ended.children;
  };

  /** So many marks end no code any more. */
  const endless = new Set<number>();
  const endOfCode = (from: number, marks: number): number => {
    if (endless.has(marks)) return -1;
    for (const run of text.slice(from).matchAll(/`+/g)) {
      if (run[0].length === marks) return from + run.index;
    }
    endless.add(marks);
    return -1;
  };

  let at = 0;
  while (at < text.length) {
    const char = text[at];
    PLAIN.lastIndex = at;
    const plain = PLAIN.exec(text)?.[0];
    if (plain) {
      add(plain);
      at += plain.length;
    } else if (char === "\\") {
      const next = text[at + 1] ?? "";
      const isEscape = PUNCTUATION.test(next);
      // Before the end of a line it only says that the line ends.
      if (isEscape || next !== "\n") add(isEscape ? next : char);
      at += isEscape ? 2 : 1;
    } else if (char === "\n") {
      const { children } = open.at(-1) ?? root;
      const last = children.at(-1);
      if (typeof last === "string") {
        children[children.length - 1] = last.trimEnd();
      }
      add({ kind: "break" });
      at += 1;
    } else if (char === "`") {
      const marks = /^`+/.exec(text.slice(at))?.[0] ?? char;
      const from = at + marks.length;
      const to = endOfCode(from, marks.length);
      if (to < 0) add(marks);
      else add({ kind: "code", text: codeOf(text.slice(from, to)) });
      at = to < 0 ? from : to + marks.length;
    } else if (text.startsWith("**", at)) {
      const children = end("**");
      if (!children) open.push({ mark: "**", children: [] });
      else if (children.length > 0) add({ kind: "bold", children });
      else add("****");
      at += 2;
    } else if (char === "[") {
      // Links are not in each other, so the one before it was none.
      const children = end("[");
      if (children) ["[", ...children].forEach(add);
      open.push({ mark: "[", children: [] });
      at += 1;
    } else if (char === "]") {
      LINK_END.lastIndex = at;
      const target = LINK_END.exec(text);
      const children = end("[");
      if (!children) {
        add("]");
        at += 1;
      } else if (!target) {
        ["[", ...children, "]"].forEach(add);
        at += 1;
      } else {
        const url = target[1].replace(/\\(.)/g, "$1");
        if (WEB_URL.test(url)) add({ kind: "link", url, children });
        else children.forEach(add);
        at += target[0].length;
      }
    } else {
      add(char);
      at += 1;
    }
  }
  end("");
  return root.children;
}

/** A space on both sides only keeps marks of the code from those around it. */
function codeOf(text: string): string {
  const line = text.replace(/\n/g, " ");
  const isWrapped = line.startsWith(" ") && line.endsWith(" ");
  return isWrapped && line.trim() !== "" ? line.slice(1, -1) : line;
}
