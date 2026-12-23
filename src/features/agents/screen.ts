import type { ScreenLine } from "@/features/terminal/screen";
import type { AgentQuestion } from "@/lib/tauri/claude";

/**
 * How a question stands on the screen of Claude Code. The numbers are those of
 * its options, from 1 on; the one after the last is for an own answer.
 */
export type QuestionLook = {
  cursor: number | "next";
  checked: number[];
  /** What is written as the own answer. */
  own?: string;
};

/** As Claude Code shows a question that nobody has touched. */
export const UNTOUCHED: QuestionLook = { cursor: 1, checked: [] };

const BOX = "[✔]";
const EMPTY_BOX = "[ ]";
const PLACEHOLDER = "Typesomething(?:else)?[.…]?";
/** Says what a key does. Those that do not fit next to each other are left out. */
const HINT = "(?:[↑↓←→/]+|enter|space|tab|ctrl\\+\\w)to[^·]{1,40}·";
/** What does not fit is cut off above, and this is told below. */
const FOOTER = `(↑\\d+morelines?)?(?:${HINT})*esctocancel`;
const RULE = /^─{8,}/;
/** Claude Code shows this in the place of a long text. */
const PASTED = /^(?:\[Pastedtext#\d+(?:\+\d+lines)?\])+$/;

/** Claude Code draws a line beside a question that is long. */
const BESIDE = /^\s*│/u;

/** Without what depends on how wide the terminal is. */
const compact = (text: string) => text.replace(/\s+/gu, "");

/** All of a screen, and where in it something begins after an empty row. */
function everything(screen: ScreenLine[]) {
  let shown = "";
  const beginnings = new Set<number>();
  let isAfterEmpty = false;
  for (const { text } of screen) {
    const row = compact(text.replace(BESIDE, ""));
    if (row && isAfterEmpty) beginnings.add(shown.length);
    isAfterEmpty = row === "";
    shown += row;
  }
  return { shown, beginnings };
}

/**
 * Whether right above `end` there is `text`, or all of it that fits, but at
 * least the part of it that begins with `needed`. Null: from its beginning on,
 * as something else can end in the same way.
 */
function hasAbove(
  screen: ScreenLine[],
  end: string,
  text: string,
  needed: string | null,
): boolean {
  const { shown, beginnings } = everything(screen);
  // The last one: what Claude wrote before can look like it.
  const found = [...shown.matchAll(new RegExp(end + FOOTER, "g"))].at(-1);
  if (!found) return false;
  const above = shown.slice(0, found.index);
  if (needed === null) {
    return above.endsWith(text) && beginnings.has(above.length - text.length);
  }
  const isCut = found[1] !== undefined && above !== "";
  return (
    above.endsWith(text) ||
    (isCut && above.endsWith(needed) && text.endsWith(above))
  );
}

/**
 * Whether exactly this question stands there and looks like this. When it does
 * not, nothing may be pressed: a number would mean something else. Where it does
 * not fit, the options with their marks still have to be seen, and all of the
 * question when it is not the `only` one that Claude asks. What is chosen was
 * seen before anything was written as the own answer.
 */
export function showsQuestion(
  screen: ScreenLine[],
  { question, options, multiSelect }: AgentQuestion,
  { cursor, checked, own }: QuestionLook,
  only = false,
): boolean {
  const start = (number: number) => {
    const box = checked.includes(number) ? BOX : EMPTY_BOX;
    const mark = number === cursor ? "❯" : "";
    return `${mark}${number}.${multiSelect ? compact(box) : ""}`;
  };
  const last = start(options.length + 1) + compact(own ?? "");
  const list =
    options
      .map(
        ({ label, description }, index) =>
          start(index + 1) + compact(label) + compact(description),
      )
      .join("") + last;
  const above = compact(question) + list;
  const end = [
    own === undefined ? PLACEHOLDER : "",
    multiSelect ? `${cursor === "next" ? "❯" : ""}(?:Next|Submit)` : "",
  ].join("");
  const needed = own !== undefined ? last : only ? list : null;
  return hasAbove(screen, end, above, needed);
}

/** Whether Claude Code lists these answers and asks to send them. */
export function showsReview(
  screen: ScreenLine[],
  questions: AgentQuestion[],
  answers: string[],
): boolean {
  const list = questions.map(
    ({ header }, index) => `${compact(header)}:${compact(answers[index]!)}`,
  );
  // Each of the others was seen when the next question came.
  return hasAbove(
    screen,
    "❯1\\.Submitanswers2\\.Cancel",
    list.join(""),
    list.at(-1) ?? "",
  );
}

/**
 * What stands in the field for a new message, or null when there is no such
 * field, as while Claude Code asks something.
 */
export function messageField(screen: ScreenLine[]): string | null {
  const rules = screen.flatMap(({ text }, row) => (RULE.test(text) ? [row] : []));
  const [above, below] = rules.slice(-2);
  if (above === undefined || below === undefined) return null;
  const [first, ...more] = screen.slice(above + 1, below);
  // Another sign means that it is not a message but, say, a shell command.
  if (!first?.text.startsWith("❯")) return null;
  return compact([first.plain.slice(1), ...more.map(({ plain }) => plain)].join(""));
}

/** Whether the field holds this text and nothing else. */
export function fieldHolds(field: string | null, text: string): boolean {
  return field !== null && (field === compact(text) || PASTED.test(field));
}
