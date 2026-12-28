import { describe, expect, it } from "vitest";
import type { JiraStatus } from "@/lib/tauri/jira";
import { jiraRow } from "@/test/jiraApi";
import { columnsOf, projectsOf, takes } from "./boardColumns";

const status = (
  name: string,
  category: JiraStatus["category"] = "indeterminate",
): JiraStatus => ({ name, category });
const OPEN = status("Open", "new");
const REVIEW = status("Review");
const DONE = status("Done", "done");

const row = (key: string, of: JiraStatus) => jiraRow(key, { status: of });
const shown = (...args: Parameters<typeof columnsOf>) =>
  columnsOf(...args).map(({ status: { name }, rows }) =>
    [name, ...rows.map(({ key }) => key)].join(" "),
  );

describe("the columns", () => {
  it("are all statuses, and in any case those of the issues", () => {
    const rows = [row("ABC-1", status("Doing")), row("ABC-2", OPEN)];
    expect(shown(rows, [], "en")).toEqual(["Open ABC-2", "Doing ABC-1"]);
    expect(shown(rows, [DONE, OPEN, REVIEW], "en")).toEqual([
      "Open ABC-2",
      "Doing ABC-1",
      "Review",
      "Done",
    ]);
  });

  it("keep the order in which the issues came", () => {
    const rows = ["ABC-9", "ABC-1", "ABC-5"].map((key) => row(key, OPEN));
    expect(shown(rows, [], "en")).toEqual(["Open ABC-9 ABC-1 ABC-5"]);
  });

  it("stand by their names in the language of the app", () => {
    const names = ["Zor", "Ürün", "Çözüldü", "İnceleme", "Ispat", "Dene"];
    const all = names.map((name) => status(name));
    expect(shown([], all, "tr")).toEqual([
      "Çözüldü",
      "Dene",
      "Ispat",
      "İnceleme",
      "Ürün",
      "Zor",
    ]);
    // In whichever order they were read.
    expect(shown([], [...all].reverse(), "tr")).toEqual(shown([], all, "tr"));
  });

  it("are one for the same name and class, also of two projects", () => {
    const rows = [row("ABC-1", REVIEW), row("XYZ-1", { ...REVIEW })];
    expect(shown(rows, [REVIEW, { ...REVIEW }], "en")).toEqual([
      "Review ABC-1 XYZ-1",
    ]);
    // One name can mean something else in each of them.
    const other = status("Review", "done");
    expect(shown([...rows, row("DEF-1", other)], [], "en")).toEqual([
      "Review ABC-1 XYZ-1",
      "Review DEF-1",
    ]);
  });
});

describe("the projects", () => {
  it("are those of the issues, each of them once", () => {
    const rows = ["B-1", "A_2-7", "B-2", "C-1"].map((key) => jiraRow(key));
    expect(projectsOf(rows)).toEqual(["B", "A_2", "C"]);
  });
});

describe("a column", () => {
  it("takes no status of another project", () => {
    const card = row("ABC-1", OPEN);
    expect(takes(REVIEW, card, [OPEN, REVIEW])).toBe(true);
    expect(takes(DONE, card, [OPEN, REVIEW])).toBe(false);
    // The project uses the name for something else.
    expect(takes(status("Review", "done"), card, [OPEN, REVIEW])).toBe(false);
  });

  it("takes no card that is there already, nor before it is known", () => {
    const card = row("ABC-1", OPEN);
    expect(takes(OPEN, card, [OPEN, REVIEW])).toBe(false);
    expect(takes(REVIEW, card, undefined)).toBe(false);
  });
});
