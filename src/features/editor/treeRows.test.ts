import { describe, expect, it } from "vitest";
import type { FolderEntry, FolderListing } from "@/lib/tauri/editor";
import { nearestRow, rowsOf, typedRow, type TreeRow } from "./treeRows";

const entry = (name: string, more: Partial<FolderEntry> = {}): FolderEntry => ({
  name,
  isFolder: false,
  isIgnored: false,
  opens: true,
  ...more,
});
const folder = (name: string, more: Partial<FolderEntry> = {}) =>
  entry(name, { isFolder: true, ...more });
const listing = (...entries: FolderEntry[]): FolderListing => ({
  entries,
  isCut: false,
});
const paths = (rows: TreeRow[]) =>
  rows.map((row) => (row.kind === "entry" ? row.path : `${row.kind} ${row.path}`));

const shop = {
  "": listing(folder("src"), folder("test"), entry("README.md")),
  src: listing(folder("ui"), entry("app.ts")),
  "src/ui": listing(entry("Row.tsx")),
};

describe("rowsOf", () => {
  it("has only what is in opened folders", () => {
    const rows = (...opened: string[]) =>
      paths(
        rowsOf({
          folders: shop,
          opened: Object.fromEntries(opened.map((path) => [path, true])),
          problems: {},
        }),
      );
    expect(rows()).toEqual(["src", "test", "README.md"]);
    expect(rows("src", "src/ui")).toEqual([
      "src",
      "src/ui",
      "src/ui/Row.tsx",
      "src/app.ts",
      "test",
      "README.md",
    ]);
    // Opened, but in one that is closed.
    expect(rows("src/ui")).toEqual(["src", "test", "README.md"]);
    // Not read yet.
    expect(rows("test")).toEqual(["src", "test", "README.md"]);
  });

  it("says how deep a row is, and which of how many", () => {
    const rows = rowsOf({
      folders: shop,
      opened: { src: true },
      problems: {},
    });
    expect(rows[2]).toMatchObject({
      path: "src/app.ts",
      name: "app.ts",
      level: 2,
      position: 2,
      count: 2,
      isOpen: false,
    });
    expect(rows[0]).toMatchObject({ level: 1, position: 1, count: 3, isOpen: true });
  });

  it("has a row for what a folder leaves out, and one for why it is not read", () => {
    const rows = rowsOf({
      folders: { ...shop, src: { entries: [entry("a.ts")], isCut: true } },
      opened: { src: true, test: true },
      problems: { test: "no permission" },
    });
    expect(paths(rows)).toEqual([
      "src",
      "src/a.ts",
      "cut src",
      "test",
      "problem test",
      "README.md",
    ]);
    expect(rows[4]).toMatchObject({ text: "no permission", level: 2 });
    expect(
      paths(rowsOf({ folders: {}, opened: {}, problems: { "": "gone" } })),
    ).toEqual(["problem "]);
  });

  it("has every entry of the largest folder, and then the row about the rest", () => {
    const entries = Array.from({ length: 2000 }, (_, n) => entry(`f${n}`));
    const rows = rowsOf({
      folders: { "": listing(folder("test")), test: { entries, isCut: true } },
      opened: { test: true },
      problems: {},
    });
    expect(paths(rows)).toEqual([
      "test",
      ...entries.map(({ name }) => `test/${name}`),
      "cut test",
    ]);
    expect(rows[2000]).toMatchObject({ position: 2000, count: 2000, level: 2 });
  });

  it("takes no folder for opened because of its name", () => {
    const names = ["__proto__", "constructor", "toString"];
    const folders = { "": listing(...names.map((name) => folder(name))) };
    const rows = rowsOf({ folders, opened: {}, problems: {} });
    expect(paths(rows)).toEqual(names);
    expect(rows.some((row) => row.kind === "entry" && row.isOpen)).toBe(false);
  });

  it("opens nothing that leads elsewhere", () => {
    const folders = {
      "": listing(folder("out", { opens: false })),
      out: listing(entry("secret")),
    };
    const rows = rowsOf({ folders, opened: { out: true }, problems: {} });
    expect(paths(rows)).toEqual(["out"]);
  });
});

describe("typedRow", () => {
  const rows = rowsOf({
    folders: {
      "": listing(
        folder("src"),
        folder("scripts"),
        entry("İzmir.md"),
        entry("Service.ts"),
        entry("sü.md".normalize("NFD")),
      ),
    },
    opened: {},
    problems: {},
  });
  const find = (from: string | null, typed: string) => typedRow(rows, from, typed)?.path;

  it("goes on to the next name with this letter, and around", () => {
    expect(find(null, "s")).toBe("src");
    expect(find("src", "s")).toBe("scripts");
    expect(find("scripts", "s")).toBe("Service.ts");
    expect(find("Service.ts", "s")).toBe("sü.md".normalize("NFD"));
    expect(find("sü.md".normalize("NFD"), "s")).toBe("src");
    // Pressed again and again.
    expect(find("src", "ss")).toBe("scripts");
    expect(find("src", "x")).toBeUndefined();
  });

  it("stays with several letters as long as they fit", () => {
    expect(find("src", "sr")).toBe("src");
    expect(find("src", "sc")).toBe("scripts");
    expect(find("src", "ser")).toBe("Service.ts");
  });

  it("knows Turkish letters, however the disk writes them", () => {
    expect(find("src", "i")).toBe("İzmir.md");
    expect(find("src", "sü")).toBe("sü.md".normalize("NFD"));
  });
});

describe("nearestRow", () => {
  const rows = (opened: Record<string, true>, folders = shop) =>
    rowsOf({ folders, opened, problems: {} });

  it("is the row itself, or the one above that is left", () => {
    const before = rows({ src: true, "src/ui": true });
    expect(nearestRow(before, before, "src/app.ts")).toBe("src/app.ts");
    expect(nearestRow(before, rows({}), "src/ui/Row.tsx")).toBe("src");
    const without = { ...shop, "": listing(folder("src"), folder("test")) };
    expect(nearestRow(before, rows({}, without), "README.md")).toBe("test");
  });

  it("is the first one when nothing above is left", () => {
    const other = { ...shop, "": listing(entry("other.md")) };
    expect(nearestRow(rows({}), rows({}, other), "src")).toBe("other.md");
    expect(nearestRow(rows({}), [], "src")).toBeNull();
    expect(nearestRow([], rows({}), null)).toBe("src");
  });
});
