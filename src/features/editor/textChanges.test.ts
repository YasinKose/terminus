import { ChangeSet, Text } from "@codemirror/state";
import { describe, expect, it } from "vitest";
import { changesTo, changeTo } from "./textChanges";

const HIGH = "\uD83D";

describe("changeTo", () => {
  it("has nothing to do for the same text", () => {
    expect(changeTo("abc", "abc")).toBeNull();
  });

  it.each([
    ["one\ntwo\nthree", "one\n2\nthree", { from: 4, to: 7, insert: "2" }],
    ["ab", "axb", { from: 1, to: 1, insert: "x" }],
    ["aaa", "aa", { from: 2, to: 3, insert: "" }],
    ["aa", "aaa", { from: 2, to: 2, insert: "a" }],
    ["", "a", { from: 0, to: 0, insert: "a" }],
    ["a", "", { from: 0, to: 1, insert: "" }],
  ])("replaces only what differs: %j to %j", (now, next, change) => {
    expect(changeTo(now, next)).toEqual(change);
  });

  it("replaces both halves of an emoji", () => {
    // The first halves are the same here, the second ones below.
    expect(changeTo("a😀b", "a😁b")).toEqual({ from: 1, to: 3, insert: "😁" });
    expect("😀"[1]).toBe("🨀"[1]);
    expect(changeTo("a😀b", "a🨀b")).toEqual({ from: 1, to: 3, insert: "🨀" });
  });

  it("does not leave half of an emoji that is added to the same one", () => {
    const change = changeTo("😀", "😀😀");
    expect(change).toEqual({ from: 2, to: 2, insert: "😀" });
    expect(change?.insert.endsWith(HIGH)).toBe(false);
  });
});

describe("changesTo", () => {
  const lines = (count: number, name = "line") =>
    Array.from({ length: count }, (_, at) => `${name} ${at}\n`);
  // Given as a string, a "\r" would become a "\n".
  const linesOf = (text: string) => Text.of(text.split("\n"));
  const change = (now: string, next: string) =>
    ChangeSet.of(
      changesTo(now, next).map(({ insert, ...place }) => ({
        ...place,
        insert: linesOf(insert),
      })),
      now.length,
    );
  const apply = (now: string, next: string) =>
    change(now, next).apply(linesOf(now)).toString();
  /** What stands behind this place after the change. */
  const behind = (now: string, next: string, place: string) =>
    next.slice(change(now, next).mapPos(now.indexOf(place), -1));

  it("has nothing to do for the same text", () => {
    expect(changesTo("a\nb", "a\nb")).toEqual([]);
  });

  it("leaves alone what is between two changes", () => {
    const now = ["import a;\n", ...lines(50), "end();\n"].join("");
    const next = ["import a;\nimport b;\n", ...lines(50), "stop();\n"].join("");
    expect(apply(now, next)).toBe(next);
    expect(behind(now, next, "ne 25\n")).toMatch(/^ne 25\n/);
  });

  it("does so also for many changes in a long text", () => {
    const now = lines(5_000, "const value of line");
    const next = now.map((line, at) =>
      at % 100 === 7 ? line.replace("value", "VALUE") : line,
    );
    const [before, after] = [now.join(""), next.join("")];
    expect(changesTo(before, after)).toHaveLength(50);
    expect(apply(before, after)).toBe(after);
    expect(behind(before, after, "of line 2307\n")).toMatch(/^of line 2307\n/);
  });

  it.each([
    ["far apart", 9_000],
    ["more than it can look for one by one", 9],
  ])("does so also when they are %s", (_, every) => {
    // Every other line is there many times, as in real files.
    const now = lines(100_000).map((line, at) => (at % 2 ? line : "},\n"));
    const next = now.map((line, at) =>
      at % every === 7 ? line.replace("line", "LINE") : line,
    );
    const [before, after] = [now.join(""), `new\n${next.join("")}more\n`];
    const began = performance.now();
    expect(apply(before, after)).toBe(after);
    expect(performance.now() - began).toBeLessThan(2_000);
    for (const at of [101, 33_335, 50_001, 77_777, 99_999]) {
      const [line] = behind(before, after, `line ${at}\n`).split("\n", 1);
      expect(line).toBe(`line ${at}`);
    }
  });

  it("follows the longer part when two parts have changed places", () => {
    const [short, long] = [lines(600, "short"), lines(1_800, "long")];
    const [now, next] = [
      [...short, ...long].join(""),
      [...long, ...short].join(""),
    ];
    expect(apply(now, next)).toBe(next);
    expect(behind(now, next, "long 900\n")).toMatch(/^long 900\n/);
  });

  it("keeps the place in a line that is changed somewhere else", () => {
    const now = "one\nconst a = first(b);\nthree\n";
    const next = "one\nlet a = first(b);\nthree\nfour\n";
    expect(behind(now, next, "(b)")).toBe("(b);\nthree\nfour\n");
  });

  it("puts new lines before the line that somebody is at, not behind it", () => {
    const now = "one\ntwo\nthree\n";
    const next = "one\nnew\nnewer\ntwo\nthree\n";
    expect(apply(now, next)).toBe(next);
    expect(behind(now, next, "two")).toBe("two\nthree\n");
  });

  it.each<[string, string, string]>([
    [
      "is quite another one",
      lines(40_000, "a").join(""),
      lines(40_000, "b").join(""),
    ],
    // The library alone would need minutes for these.
    ["has only empty lines", "\n".repeat(2e6), `a${"\n".repeat(2e6)}b`],
    ["is one line of zeros", "0".repeat(2e6), `1${"0".repeat(2e6)}1`],
  ])("is quick for a large text that %s", (_, now, next) => {
    const began = performance.now();
    expect(changesTo(now, next)).toHaveLength(1);
    expect(performance.now() - began).toBeLessThan(2_000);
    expect(apply(now, next)).toBe(next);
  });

  it.each([
    ["", "a\n"],
    ["a\n", ""],
    ["\n", "\n\n"],
    ["\n\nb", "\n\n\nb\n"],
    ["a", "a\n"],
    ["a\nb", "a"],
    ["\na", "b\na"],
  ])("ends with exactly the other text: %j to %j", (now, next) => {
    expect(apply(now, next)).toBe(next);
  });

  it("does so for any text, and never begins or ends inside of a character", () => {
    // The same each time.
    let seed = 7;
    const random = (below: number) => {
      seed = (seed * 48_271) % 2_147_483_647;
      return seed % below;
    };
    const parts = ["a", "b", "\n", "\n", "😀", "😁", "🨀", "\r", "é", "word "];
    const some = (count: number) =>
      Array.from({ length: count }, () => parts[random(parts.length)]);
    const isInside = (text: string, at: number) =>
      /^[\uD800-\uDBFF][\uDC00-\uDFFF]$/.test(text.slice(at - 1, at + 1));

    for (let round = 0; round < 3_000; round += 1) {
      const own = some(random(40));
      const other = [...own];
      for (let edits = random(5); edits >= 0; edits -= 1) {
        other.splice(random(other.length + 1), random(4), ...some(random(4)));
      }
      const [now, next] = [own.join(""), other.join("")];
      expect(apply(now, next)).toBe(next);
      for (const { from, to } of changesTo(now, next)) {
        expect([from, to].some((at) => isInside(now, at))).toBe(false);
      }
    }
  });
});
