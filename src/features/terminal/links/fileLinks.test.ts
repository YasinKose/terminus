import { Unicode11Addon } from "@xterm/addon-unicode11";
import { Terminal, type ILink } from "@xterm/xterm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createFileLinks, parseFileUrl } from "./fileLinks";
import { findPaths, withoutOverlaps } from "./filePaths";

const pathsIn = (line: string) => findPaths(line).map(({ path }) => path);

describe("text that may name a file", () => {
  it.each([
    ["see src/pay.ts for it", "src/pay.ts"],
    ["⏺ Update(src/pay.ts)", "src/pay.ts"],
    ["  ⎿  Wrote 3 lines to src/pay.ts.", "src/pay.ts"],
    ["@src/pay.ts'i düzelt", "src/pay.ts"],
    ["--- a/src/pay.ts", "a/src/pay.ts"],
    ["--config=./vite.config.ts", "./vite.config.ts"],
    ['File "/tmp/my file.py", line 3', "/tmp/my file.py"],
    ["app/(shop)/[slug]/page.tsx", "app/(shop)/[slug]/page.tsx"],
    ["(package.json)", "package.json"],
    [".gitignore", ".gitignore"],
    ["~/ödeme/şema.sql", "~/ödeme/şema.sql"],
    ["C:\\shop\\pay.ts", "C:\\shop\\pay.ts"],
  ])("%s", (line, path) => {
    expect(pathsIn(line)).toContain(path);
  });

  it.each([
    ["src/pay.ts:12", 12, undefined],
    ["src/pay.ts:12:5: error", 12, 5],
    ["src/pay.ts:12-20", 12, undefined],
    ["src/pay.ts(12,5): error TS1", 12, 5],
    ["at pay (src/pay.ts:12:5)", 12, 5],
  ])("leads to the place: %s", (text, line, column) => {
    expect(findPaths(text)).toContainEqual(
      expect.objectContaining({ path: "src/pay.ts", line, column }),
    );
  });

  it("is not in plain words and web addresses", () => {
    for (const line of [
      "It is done. Really!",
      "https://example.com/src/pay.ts",
      "(http://localhost:3000/a.html)",
      "/ // ... 12:30 3.5",
      "",
    ]) {
      expect(pathsIn(line)).toEqual([]);
    }
  });

  it("does not take long with long lines", () => {
    const started = performance.now();
    for (const text of ["a/", "a.b", "(", '"', ":1", "a/b.c:1 "]) {
      findPaths(text.repeat(5000 / text.length));
    }
    expect(performance.now() - started).toBeLessThan(500);
  });

  it("is the longest that exists", () => {
    const all = findPaths("app/(shop)/page.tsx:3");
    expect(withoutOverlaps(all)).toEqual([
      expect.objectContaining({ path: "app/(shop)/page.tsx", line: 3 }),
    ]);
  });
});

describe("addresses of files", () => {
  it.each([
    ["file:///shop/my%20file.ts", { path: "/shop/my file.ts" }],
    ["file://my-mac.local/shop/a.ts#L12", { path: "/shop/a.ts", line: 12 }],
    ["file:///shop/a.ts#7", { path: "/shop/a.ts", line: 7 }],
    ["file:///C:/shop/a.ts", { path: "C:/shop/a.ts" }],
  ])("%s", (url, place) => {
    expect(parseFileUrl(url)).toEqual(expect.objectContaining(place));
  });

  it("are not those of anything else", () => {
    for (const url of ["https://e.com/a.ts", "vscode://file/a", "a.ts", "file:///%E0"]) {
      expect(parseFileUrl(url)).toBeNull();
    }
  });
});

describe("links to files", () => {
  let term: Terminal;
  const find = vi.fn<(paths: string[]) => Promise<(string | null)[]>>();
  const activate = vi.fn();

  beforeEach(() => {
    find.mockReset();
    activate.mockReset();
    term = new Terminal({ cols: 20, rows: 6, allowProposedApi: true });
    term.loadAddon(new Unicode11Addon());
    term.unicode.activeVersion = "11";
  });
  afterEach(() => term.dispose());

  const provider = () =>
    createFileLinks(term, { find, activate, hover: vi.fn(), leave: vi.fn() });
  const write = (data: string) =>
    new Promise<void>((resolve) => term.write(data, resolve));
  const exists = (...files: string[]) =>
    find.mockImplementation(async (paths) =>
      paths.map((path) => (files.includes(path) ? `/shop/${path}` : null)),
    );
  const linksOf = (row: number) =>
    new Promise<ILink[] | undefined>((resolve) =>
      provider().provideLinks(row, resolve),
    );

  it("are only for files that exist", async () => {
    exists("a.ts");
    await write("a.ts b.ts\r\nplain words");
    const links = await linksOf(1);
    expect(links?.map(({ text }) => text)).toEqual(["a.ts"]);
    expect(await linksOf(2)).toBeUndefined();
    expect(find).toHaveBeenCalledOnce();
    links![0]!.activate(new MouseEvent("click"), "a.ts");
    expect(activate.mock.calls[0]![1]).toEqual({ path: "/shop/a.ts" });
  });

  it("cover wide characters and wrapped lines", async () => {
    exists("src/long/name.ts");
    await write("👍 é ok src/long/name.ts:12 ok");
    for (const row of [1, 2]) {
      expect((await linksOf(row))?.[0]).toMatchObject({
        text: "src/long/name.ts:12",
        range: { start: { x: 9, y: 1 }, end: { x: 7, y: 2 } },
      });
    }
  });

  it("stay away when the files cannot be looked up", async () => {
    find.mockRejectedValue(new Error("gone"));
    await write("a.ts");
    expect(await linksOf(1)).toBeUndefined();
  });

  it("do not lead to a file that is no longer shown", async () => {
    let late: (files: (string | null)[]) => void = () => undefined;
    find.mockReturnValueOnce(new Promise((resolve) => (late = resolve)));
    await write("first.ts");
    const links = linksOf(1);
    await write("\r\x1b[Kother.ts");
    late(["/shop/first.ts"]);
    expect(await links).toBeUndefined();

    // xterm keeps a link that the mouse was near.
    exists("other.ts");
    const [kept] = (await linksOf(1))!;
    await write("\r\x1b[Kthird.ts");
    kept!.activate(new MouseEvent("click"), "other.ts");
    expect(activate).not.toHaveBeenCalled();
  });

  it("do not answer for a line the mouse has left", async () => {
    let late: (files: (string | null)[]) => void = () => undefined;
    find.mockReturnValueOnce(new Promise((resolve) => (late = resolve)));
    await write("a.ts\r\nplain");
    const links = provider();
    const first = vi.fn();
    links.provideLinks(1, first);
    links.provideLinks(2, vi.fn());
    late(["/shop/a.ts"]);
    await Promise.resolve();
    await new Promise((resolve) => setTimeout(resolve));
    expect(first).not.toHaveBeenCalled();
  });
});
