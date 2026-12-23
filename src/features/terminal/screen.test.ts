import { Unicode11Addon } from "@xterm/addon-unicode11";
import { Terminal } from "@xterm/xterm";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { readScreen } from "./screen";

let term: Terminal;
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  term = new Terminal({ cols: 12, rows: 3, allowProposedApi: true });
  term.loadAddon(new Unicode11Addon());
  term.unicode.activeVersion = "11";
});
afterEach(() => {
  term.dispose();
  vi.useRealTimers();
});

const write = async (data: string) => {
  const written = new Promise<void>((resolve) => term.write(data, resolve));
  vi.runAllTimers();
  await written;
};
const same = (text: string) => ({ text, plain: text });

it("reads the newest rows, without what is dim", async () => {
  await write("one\r\ntwo\r\n漢 ğ  x\r\n❯ \u001b[2mhint\u001b[22m ok");
  const rows = [same("two"), same("漢 ğ  x"), { text: "❯ hint ok", plain: "❯      ok" }];
  expect(readScreen(term)).toEqual(rows);
  // Where the user looks does not matter.
  term.scrollToTop();
  expect(readScreen(term)).toEqual(rows);
});

it("takes the cursor on a hint for a part of it", async () => {
  await write(
    "❯ \u001b[7mP\u001b[27;2mress up\u001b[22m\r\n" +
      "❯ /mo\u001b[7md\u001b[27;2mel\u001b[22m\r\n" +
      "❯ ab\u001b[7mc\u001b[27md",
  );
  expect(readScreen(term).map(({ plain }) => plain)).toEqual([
    "❯",
    "❯ /mo",
    "❯ abcd",
  ]);
});

it("reads the screen that a program has for itself", async () => {
  await write("shell\u001b[?1049h\u001b[Hprogram");
  expect(readScreen(term)).toEqual([same("program"), same(""), same("")]);
});
