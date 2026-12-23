import { isMark, PLACEHOLDER } from "./placeholders";

/** A graphics command, or the reset of the whole terminal. */
const START = /\x1b(?:_G|c)/;
/** Drawn by the terminal's own text, the placeholder is an empty box. */
const HIDE = "\x1b[8m";
const SHOW = "\x1b[28m";
/** One image; a command that never ends must not fill the memory. */
export const MAX_PAYLOAD_CHARS = 24 * 1024 * 1024;

/**
 * Picks the kitty graphics commands out of what programs write, and resets, so
 * that both keep their order. The text stays as it is: xterm skips the commands
 * by itself.
 */
export class GraphicsStream {
  /** The end of a text that may be the start of a command. */
  private start = "";
  /** What came of a command so far; null outside of one. */
  private open: string[] | null = null;
  private openChars = 0;
  private hidden = false;

  constructor(
    private readonly onCommand: (command: string) => void,
    private readonly onReset: () => void,
  ) {}

  /** What the terminal should get instead of `data`. */
  take(data: string): string {
    this.findCommands(data);
    return this.hidden || data.includes(PLACEHOLDER)
      ? this.hidePlaceholders(data)
      : data;
  }

  private findCommands(data: string): void {
    // Nearly all output ends here.
    if (
      this.open === null &&
      this.start === "" &&
      !data.includes("\x1b_") &&
      !data.includes("\x1bc") &&
      !data.endsWith("\x1b")
    ) {
      return;
    }
    let text = this.start + data;
    this.start = "";
    for (;;) {
      if (this.open === null) {
        const found = START.exec(text);
        if (!found) {
          this.start = /\x1b_?$/.exec(text)?.[0] ?? "";
          return;
        }
        text = text.slice(found.index + found[0].length);
        if (found[0] === "\x1bc") {
          this.onReset();
          continue;
        }
        this.open = [];
        this.openChars = 0;
      }
      const end = text.indexOf("\x1b");
      this.collect(end < 0 ? text : text.slice(0, end));
      if (end < 0) return;
      if (end === text.length - 1) {
        this.start = "\x1b";
        // The next text tells whether this is the end.
        return;
      }
      const command = this.open;
      this.open = null;
      text = text.slice(end);
      if (text.startsWith("\x1b\\") && this.openChars <= MAX_PAYLOAD_CHARS) {
        this.onCommand(command.join(""));
      }
    }
  }

  private collect(part: string): void {
    this.openChars += part.length;
    if (this.openChars > MAX_PAYLOAD_CHARS) this.open = [];
    else if (part) this.open?.push(part);
  }

  private hidePlaceholders(data: string): string {
    let result = "";
    let from = 0;
    while (from < data.length) {
      if (!this.hidden) {
        const at = data.indexOf(PLACEHOLDER, from);
        if (at < 0) return result + data.slice(from);
        result += data.slice(from, at) + HIDE;
        this.hidden = true;
        from = at;
      }
      let to = from;
      while (to < data.length) {
        const letter = String.fromCodePoint(data.codePointAt(to)!);
        if (letter !== PLACEHOLDER && !isMark(letter)) break;
        to += letter.length;
      }
      result += data.slice(from, to);
      from = to;
      // At the end of the text, marks of the last one can still follow, and a
      // sequence before them would part them from it.
      if (from < data.length) {
        result += SHOW;
        this.hidden = false;
      }
    }
    return result;
  }
}
