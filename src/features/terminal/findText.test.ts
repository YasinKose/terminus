import { Unicode11Addon } from "@xterm/addon-unicode11";
import { Terminal } from "@xterm/xterm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { collectKeys, countWords, findText, revealText } from "./findText";

describe("text in the output", () => {
  let term: Terminal;

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    term = new Terminal({ cols: 20, rows: 5, allowProposedApi: true });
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
  const selected = () => {
    // It draws, which only works in a browser.
    const select = vi.spyOn(term, "select").mockImplementation(() => undefined);
    const last = () => {
      const [column, row, length] = select.mock.lastCall!;
      const text = Array.from({ length: Math.ceil((column + length) / term.cols) })
        .map((_, y) =>
          term.buffer.active.getLine(row + y)!.translateToString(false),
        )
        .join("");
      return text.slice(column, column + length);
    };
    return { select, last };
  };

  it("is found in any case, the newest first", async () => {
    await write("İade 1\r\nother\r\nIADE 2\r\nıade 3\r\n");
    const found = findText(term, "iade", 2);
    expect(found.count).toBe(3);
    expect(found.matches.map(({ line }) => line)).toEqual(["ıade 3", "IADE 2"]);
    expect(found.wholeScreen).toBe(false);
    expect(findText(term, "nothing", 2)).toMatchObject({ count: 0, matches: [] });
  });

  it("is counted by word, one for each line", async () => {
    await write("VPN vpn\r\nvpn sunucu\r\nSUNUCU ile İade\r\n");
    expect(countWords(term, ["vpn", "sunucu", "iade", "none"])).toEqual([
      2, 2, 1, 0,
    ]);
    // As the file names of a Mac come.
    await write("s\u0327irket\r\n");
    expect(countWords(term, ["şirket"])).toEqual([1]);
  });

  it("is counted in a line that is longer than what is looked through", async () => {
    term.options.scrollback = 5000;
    await write(`${"x".repeat(20 * 3100)} vpn`);
    expect(countWords(term, ["vpn"])).toEqual([1]);
    expect(countWords(term, [])).toEqual([]);
  });

  it("has the keys of issues, the newest first and once for each line", async () => {
    // A row has 20 cells, so the second key goes on below.
    await write("ABC-1 and abc-1\r\nfix the bug in XYZ-1234\r\nABC-1 UTF-8\r\n");
    expect(collectKeys(term, ["ABC", "XYZ"])).toEqual([
      { key: "ABC-1", lines: 2 },
      { key: "XYZ-1234", lines: 1 },
    ]);
    await write("XYZ-1234\r\nXYZ-9\r\n");
    expect(collectKeys(term, ["ABC", "XYZ"]).map(({ key }) => key)).toEqual([
      "XYZ-9",
      "XYZ-1234",
      "ABC-1",
    ]);
    expect(collectKeys(term, [])).toEqual([]);
  });

  it("is found across the end of a row", async () => {
    await write(`${"a ".repeat(9)}refund button\r\nnext`);
    const [match] = findText(term, "refund button", 1).matches;
    expect(match).toMatchObject({ row: 0, start: 18, length: 13 });
    const { last } = selected();
    revealText(term, match!);
    expect(last()).toBe("refund button");
  });

  it("is shown where it went meanwhile", async () => {
    await write("👍 refund here\r\n");
    const [match] = findText(term, "REFUND", 1).matches;
    await write("more\r\n".repeat(8));
    const { select } = selected();
    revealText(term, match!);
    expect(select).toHaveBeenLastCalledWith(3, 0, 6);
    expect(term.buffer.active.viewportY).toBe(0);

    // The panel it comes back to has another size. xterm drops the selection
    // after it tells so, which would take away one that is made at once.
    term.resize(20, 8);
    expect(select).toHaveBeenCalledTimes(1);
    await Promise.resolve();
    expect(select).toHaveBeenCalledTimes(2);
    vi.runAllTimers();
    term.resize(20, 5);
    await Promise.resolve();
    expect(select).toHaveBeenCalledTimes(2);
  });

  it("shows the match that is nearest among equal lines", async () => {
    await write("refund\r\n".repeat(3) + "end");
    const { matches } = findText(term, "refund", 5);
    const { select } = selected();
    revealText(term, matches[1]!);
    expect(select).toHaveBeenLastCalledWith(0, 1, 6);
  });

  it("says when a program draws on the whole screen", async () => {
    await write("refund\r\n\x1b[?1049h\x1b[Hdialog");
    expect(findText(term, "refund", 1)).toEqual({
      count: 0,
      matches: [],
      wholeScreen: true,
    });
    expect(findText(term, "dialog", 1).count).toBe(1);
  });

  it("is shown at the end of a very long line", async () => {
    await write(`${"x".repeat(1995)}refund👍`);
    const [match] = findText(term, "refund👍", 1).matches;
    const { select } = selected();
    revealText(term, match!);
    expect(select).toHaveBeenLastCalledWith(15, 99, 8);
  });

  it("does not take long in a full terminal", async () => {
    vi.useRealTimers();
    term.dispose();
    term = new Terminal({ cols: 120, rows: 40, scrollback: 10000 });
    const line = `${"lorem ipsum ".repeat(9)}\r\n`;
    await new Promise<void>((resolve) => term.write(line.repeat(10100), resolve));
    // The best of a few: other programs can keep the computer busy.
    const times = Array.from({ length: 5 }, () => {
      const started = performance.now();
      expect(findText(term, "dolor", 5).count).toBe(0);
      return performance.now() - started;
    });
    expect(Math.min(...times)).toBeLessThan(250);
  });
});
