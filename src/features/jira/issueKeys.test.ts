import { describe, expect, it } from "vitest";
import { keyFinder, offeredKey, parseJiraProjects, rankKeys } from "./issueKeys";

describe("the keys in a text", () => {
  const find = keyFinder(["ABC", "WEB_2", "WIN"]);

  it.each([
    ["ABC-12, abc-12 and feature/web_2-7-login", ["ABC-12", "ABC-12", "WEB_2-7"]],
    ["ABC-1234'ün", ["ABC-1234"]],
    ["(win-3)", ["WIN-3"]],
    ["WİN-3 wın-4", ["WIN-3", "WIN-4"]],
    ["fix_abc-4", ["ABC-4"]],
    ["ABC-1-2", ["ABC-1"]],
  ])("%s", (text, keys) => {
    expect(find(text)).toEqual(keys);
  });

  it("are only those of known projects", () => {
    expect(find("UTF-8 SHA-256 GPT-6 XABC-1 1ABC-1 ÇABC-1 ABC- ABC-x")).toEqual([]);
    expect(keyFinder([])("ABC-1 -1")).toEqual([]);
  });
});

describe("the keys of a terminal", () => {
  const shown = ["ABC-1", "ABC-2", "ABC-3", "ABC-4", "ABC-5", "ABC-6"].map(
    (key) => ({ key, lines: 1 }),
  );

  it("begin with the name, then the conversation, then the output", () => {
    expect(
      rankKeys({
        named: ["ABC-3", "ABC-3"],
        said: { "ABC-2": 4, "ABC-1": 9 },
        shown: [
          { key: "ABC-6", lines: 1 },
          { key: "ABC-5", lines: 2 },
          { key: "ABC-4", lines: 2 },
          { key: "ABC-1", lines: 40 },
        ],
      }),
    ).toEqual([
      { key: "ABC-3", times: 1 },
      { key: "ABC-1", times: 9 },
      { key: "ABC-2", times: 4 },
      { key: "ABC-5", times: 2 },
      { key: "ABC-4", times: 2 },
      { key: "ABC-6", times: 1 },
    ]);
  });

  it("are counted where they were said, or else where they are shown", () => {
    const all = { named: ["ABC-1", "ABC-2"], said: { "ABC-1": 3 }, shown: [{ key: "ABC-2", lines: 7 }] };
    expect(rankKeys(all)).toEqual([
      { key: "ABC-2", times: 7 },
      { key: "ABC-1", times: 3 },
    ]);
  });

  it("begin with the newest when they were said as often", () => {
    const said = { "ABC-1": 2, "ABC-2": 2, "ABC-3": 2 };
    const all = { named: [], said, shown: [{ key: "ABC-3", lines: 1 }, { key: "ABC-2", lines: 5 }] };
    expect(rankKeys(all).map(({ key }) => key)).toEqual(["ABC-3", "ABC-2", "ABC-1"]);
  });

  it("are offered, unless there is only a long list in the output", () => {
    expect(offeredKey({ named: [], said: {}, shown: [] })).toBeNull();
    expect(offeredKey({ named: [], said: {}, shown: shown.slice(0, 5) })).toBe("ABC-1");
    expect(offeredKey({ named: [], said: {}, shown })).toBeNull();
    expect(offeredKey({ named: ["ABC-3"], said: {}, shown })).toBe("ABC-3");
    expect(offeredKey({ named: [], said: { "ABC-4": 1 }, shown })).toBe("ABC-4");
  });
});

it("reads only codes of projects from what was saved", () => {
  const site = "https://example.atlassian.net";
  expect(parseJiraProjects({ site, codes: ["ABC", "x y", 3, "ABC", "web"] })).toEqual({
    site,
    codes: ["ABC"],
  });
  for (const saved of [null, "ABC", { site: 1, codes: [] }, { site }, { site, codes: [] }]) {
    expect(parseJiraProjects(saved)).toBeNull();
  }
});
