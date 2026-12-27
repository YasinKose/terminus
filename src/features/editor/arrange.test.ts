import { describe, expect, it } from "vitest";
import { arrange } from "./arrange";

const both = { panelHoldsWork: false, openedLast: "editor" } as const;

describe("arrange", () => {
  it.each([
    [
      "stands beside the terminals with its tree",
      { ...both, space: 944, share: null, wantsTree: true, panel: 0 },
      { gives: null, tree: true, covers: false, width: 580 },
    ],
    [
      "takes the place of the side panel",
      { ...both, space: 944, share: null, wantsTree: true, panel: 352 },
      { gives: "panel", tree: true, covers: false, width: 580 },
    ],
    [
      "gives way to a side panel that was opened last",
      {
        ...both,
        space: 944,
        share: null,
        wantsTree: true,
        panel: 352,
        openedLast: "panel",
      },
      { gives: "editor", tree: false, covers: false, width: 0 },
    ],
    [
      "covers the terminals while the side panel holds work",
      {
        ...both,
        space: 944,
        share: null,
        wantsTree: true,
        panel: 352,
        panelHoldsWork: true,
      },
      { gives: null, tree: true, covers: true, width: 592 },
    ],
    [
      "folds the tree away first",
      { ...both, space: 800, share: null, wantsTree: true, panel: 0 },
      { gives: null, tree: false, covers: false, width: 400 },
    ],
    [
      "covers the terminals when there is no room for both",
      { ...both, space: 464, share: null, wantsTree: true, panel: 0 },
      { gives: null, tree: false, covers: true, width: 464 },
    ],
    [
      "leaves the side panel where all have room",
      { ...both, space: 1600, share: 0.5, wantsTree: true, panel: 352 },
      { gives: null, tree: true, covers: false, width: 624 },
    ],
    [
      "leaves the terminals their least width",
      { ...both, space: 1600, share: 0.95, wantsTree: false, panel: 0 },
      { gives: null, tree: false, covers: false, width: 1280 },
    ],
    [
      "keeps the least width of the code beside the tree",
      { ...both, space: 1600, share: 0.1, wantsTree: true, panel: 0 },
      { gives: null, tree: true, covers: false, width: 580 },
    ],
    [
      "folds the tree away before a side panel has to go",
      { ...both, space: 1100, share: null, wantsTree: true, panel: 352 },
      { gives: null, tree: false, covers: false, width: 374 },
    ],
    [
      "keeps a side panel whose place would not be enough",
      { ...both, space: 650, share: null, wantsTree: true, panel: 352 },
      { gives: null, tree: false, covers: true, width: 298 },
    ],
    [
      "does not give way to a side panel that is closed again",
      {
        ...both,
        space: 464,
        share: null,
        wantsTree: true,
        panel: 0,
        openedLast: "panel",
      },
      { gives: null, tree: false, covers: true, width: 464 },
    ],
  ] as const)("%s", (_, input, expected) => {
    expect(arrange(input)).toEqual(expected);
  });
});
