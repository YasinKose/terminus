import i18n, { type SupportedLanguage } from "@/i18n";
import type { JiraIssue } from "@/lib/tauri/jira";
import { UNSUPPORTED } from "./markdown";

/** Of UTF-8. Rust sends no more than that. */
export const MAX_BYTES = 64 * 1024;

export const MODES = ["implement", "plan", "investigate"] as const;

export type JiraDraft = {
  mode: (typeof MODES)[number];
  /** What the user says to Claude before the words of Jira. */
  note: string;
  /** The whole text once the user has changed it. Then nothing else counts. */
  edited: string | null;
  /** A project of Terminus that was chosen for this issue. */
  projectId: string | null;
};

export const NEW_DRAFT: JiraDraft = {
  mode: "implement",
  note: "",
  edited: null,
  projectId: null,
};

export type Prepared = {
  /** Exactly what Claude gets. */
  text: string;
  bytes: number;
  /** So many of the oldest comments had no room. */
  omitted: number;
  valid: boolean;
};

/**
 * An option, a command, the shell, the memory, a file, or work on the web for
 * Claude Code, also after what nobody sees.
 */
const SPECIAL = /^[\s\p{Default_Ignorable_Code_Point}\p{Cc}]*[-/!#@&]/u;

/** With the key before a text that Claude Code would not take for one. */
export const guarded = (key: string, text: string): string =>
  SPECIAL.test(text) ? `${key}\n${text}` : text;

/**
 * What nobody sees in a text, and so could not notice before it is sent. Two of
 * them join letters and emoji.
 */
const INVISIBLE = /[^\P{Default_Ignorable_Code_Point}\u200c\u200d]/gu;
/** Between these letters and digits, the two join nothing. */
const IDLE_JOINER = /(?<=\w)[\u200c\u200d]+(?=\w)/g;
/** Some of them stand between two words, such as the end of a page. */
const CONTROL = /[^\P{Cc}\n\t]/gu;

/**
 * With one of these words anywhere in a text, Claude Code takes a mode for
 * chosen by the user, such as many agents at once. Its patterns differ in where
 * a word ends and in the hyphen, so this one asks for neither.
 */
const MODE_WORD = /ultra-?(?=code|think|plan|review)/giu;

const withLineFeeds = (text: string) => text.replace(/\r\n?/g, "\n");

/** Words of others: for Claude Code, they must be no file and no mode. */
const imported = (text: string): string =>
  withLineFeeds(text)
    .replace(INVISIBLE, "")
    .replace(IDLE_JOINER, "")
    .replace(CONTROL, " ")
    .replace(/@(?=\S)/g, "@ ")
    .replace(MODE_WORD, "$& ")
    .trim();

/**
 * With a mark at each line. Without it, a text could go on as if somebody else
 * had written the rest, such as the user.
 */
const quoted = (text: string): string => text.replace(/^/gm, "> ");

/** What can stand before the words of a line: items, and what is in them. */
const PLACE_IN_LISTS = /^(?: |[-*+] +|\d{1,9}\. +)*/;

/** With `note` where only Jira can show something. In code it is only code. */
function withNotes(text: string, note: string): string {
  let fence = "";
  const lines = withLineFeeds(text).split("\n").map((line) => {
    if (fence) {
      const isEnd = /^ *(`+) *$/.exec(line);
      if (isEnd && isEnd[1].length >= fence.length) fence = "";
      return line;
    }
    const words = line.replace(PLACE_IN_LISTS, "");
    fence = /^(`{3,})[^`]*$/.exec(words)?.[1] ?? "";
    if (words.trimEnd() !== UNSUPPORTED) return line;
    return line.slice(0, line.length - words.length) + note;
  });
  return lines.join("\n");
}

const inOneLine = (text: string) => text.replace(/\s+/g, " ").trim();

const encoder = new TextEncoder();
const bytesOf = (text: string) => encoder.encode(text).length;

function finished(key: string, written: string, omitted: number): Prepared {
  const lines = withLineFeeds(written);
  // The shell drops the last line feeds when it hands the text over.
  let end = lines.length;
  while (lines[end - 1] === "\n") end -= 1;
  const text = guarded(key, lines.slice(0, end));
  const bytes = bytesOf(text);
  const canBeRead = text.trim() !== "" && !text.includes("\0");
  return { text, bytes, omitted, valid: canBeRead && bytes <= MAX_BYTES };
}

const BETWEEN = "\n\n";

/** The text for Claude, from an issue and what the user wants of it. */
export function prepare(
  issue: JiraIssue,
  { mode, note, edited }: JiraDraft,
  language: SupportedLanguage,
): Prepared {
  const { key, title, attachments } = issue;
  if (edited !== null) return finished(key, edited, 0);

  const t = i18n.getFixedT(language);
  const unsupported = t("jira.give.unsupported");
  const names = attachments.map((name) => `- ${inOneLine(name)}`);
  const description = imported(withNotes(issue.description, unsupported));
  const parts = [
    t(`jira.give.modes.${mode}.request`),
    withLineFeeds(note).trim(),
    t("jira.give.fromJira"),
    imported(`${key}: ${inOneLine(title)}`),
    description && quoted(description),
    names.length > 0
      ? `${t("jira.give.attachments")}\n${imported(names.join("\n"))}`
      : "",
  ].filter(Boolean);
  const comments = issue.comments
    .filter(({ body }) => body.trim())
    .map(({ author, body }) => {
      const words = imported(withNotes(body, unsupported));
      return `${imported(`${inOneLine(author)}:`)}\n${quoted(words)}`;
    });
  const withComments = (some: string[]) =>
    [
      ...parts,
      ...(some.length > 0 ? [t("jira.give.comments"), ...some] : []),
      ...(issue.lacksComments ? [t("jira.give.lacksComments")] : []),
    ].join(BETWEEN);

  let bytes = bytesOf(withComments(comments));
  let omitted = 0;
  while (bytes > MAX_BYTES && omitted < comments.length) {
    bytes -= bytesOf(comments[omitted] + BETWEEN);
    omitted += 1;
  }
  return finished(key, withComments(comments.slice(omitted)), omitted);
}
