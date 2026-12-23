import { Terminal } from "@xterm/xterm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createCommandMarks, type CommandMarks } from "./commandMarks";

let term: Terminal;
let marks: CommandMarks;

beforeEach(() => {
  term = new Terminal({ cols: 20, rows: 5, scrollback: 100, allowProposedApi: true });
  marks = createCommandMarks(term);
});
afterEach(() => {
  marks.dispose();
  term.dispose();
});

const write = (data: string) =>
  new Promise<void>((resolve) => term.write(data, resolve));

/** Types a command at a prompt and prints lines of output. */
async function run(command: string, lines: number) {
  await write(`$ ${command}`);
  term.input(command);
  term.input("\r");
  await write("\r\n" + "out\r\n".repeat(lines));
}

const lineAt = (row: number) =>
  term.buffer.active.getLine(row)?.translateToString(true);
/** The line below the one that is left in view above it. */
const shown = () => lineAt(term.buffer.active.viewportY + 1);
const atBottom = () =>
  term.buffer.active.viewportY === term.buffer.active.baseY;

describe("the lines where something was entered", () => {
  it("can be gone through in both directions", async () => {
    await write("welcome\r\n");
    await run("one", 9);
    await run("two", 9);
    marks.goTo("previous");
    expect(shown()).toBe("$ two");
    marks.goTo("previous");
    expect(shown()).toBe("$ one");
    marks.goTo("previous");
    expect(shown()).toBe("$ one");
    marks.goTo("next");
    expect(shown()).toBe("$ two");
    marks.goTo("next");
    expect(atBottom()).toBe(true);
  });

  it("begin where a long command begins", async () => {
    await write("welcome\r\n");
    await run("x".repeat(50), 9);
    marks.goTo("previous");
    expect(shown()).toBe(`$ ${"x".repeat(18)}`);
  });

  it("move with the lines", async () => {
    await run("one", 9);
    await run("two", 95);
    marks.goTo("previous");
    expect(shown()).toBe("$ two");
    const { viewportY } = term.buffer.active;
    marks.goTo("previous");
    expect(term.buffer.active.viewportY).toBe(viewportY);
  });

  it("are only of what the user typed", async () => {
    await run("one", 9);
    // An empty prompt, the focus of the window, a position the program asked for.
    for (const data of ["\r", "\x1b[I", "\r", "\x1b[12;1R", "\r", "a", "\x03", "\r"]) {
      await write("$ ");
      term.input(data);
      await write("\r\nout\r\n");
    }
    marks.goTo("previous");
    expect(lineAt(term.buffer.active.viewportY)).toBe("$ one");
  });

  it("are not made in programs that fill the screen", async () => {
    await run("one", 9);
    await write("\x1b[?1049h");
    term.input("x\r");
    marks.goTo("previous");
    await write("\x1b[?1049l");
    expect(atBottom()).toBe(true);
  });
});
