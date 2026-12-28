import { describe, expect, it } from "vitest";
import { arrange } from "./arrange";

const both = { panelHoldsWork: false, openedLast: "editor" } as const;

describe("arrange", () => {
  it.each([
    [
      "stands beside the terminals with its tree",
      { ...both, space: 944, share: null, wantsTree: true, panel: 0 },
      { gives: null, tree: true, covers: false, width: 568 },
    ],
    [
      "has room for its tree in the window that Terminus opens with",
      { ...both, space: 892, share: null, wantsTree: true, panel: 0 },
      { gives: null, tree: true, covers: false, width: 568 },
    ],
    [
      "folds the tree away where the terminals would lose their least width",
      { ...both, space: 887, share: null, wantsTree: true, panel: 0 },
      { gives: null, tree: false, covers: false, width: 443.5 },
    ],
    [
      "has room for its tree over the terminals from 568 px on",
      { ...both, space: 568, share: null, wantsTree: true, panel: 0 },
      { gives: null, tree: true, covers: true, width: 568 },
    ],
    [
      "folds the tree away over the terminals below that",
      { ...both, space: 567, share: null, wantsTree: true, panel: 0 },
      { gives: null, tree: false, covers: true, width: 567 },
    ],
    [
      "takes the place of the side panel",
      { ...both, space: 944, share: null, wantsTree: true, panel: 352 },
      { gives: "panel", tree: true, covers: false, width: 568 },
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
      "covers them up to a side panel that holds work in the first window",
      {
        ...both,
        space: 892,
        share: null,
        wantsTree: true,
        panel: 352,
        panelHoldsWork: true,
      },
      { gives: null, tree: false, covers: true, width: 540 },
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
      { gives: null, tree: true, covers: false, width: 568 },
    ],
    [
      "folds the tree away before a side panel has to go",
      { ...both, space: 1100, share: null, wantsTree: true, panel: 352 },
      { gives: null, tree: false, covers: false, width: 374 },
    ],
    [
      "covers also the place of the side panel at 650 px",
      {
        ...both,
        space: 650,
        share: null,
        wantsTree: true,
        panel: 352,
      },
      { gives: "panel", tree: true, covers: true, width: 650 },
    ],
    [
      "gives way to a side panel that was opened last at 650 px",
      {
        ...both,
        space: 650,
        share: null,
        wantsTree: true,
        panel: 352,
        openedLast: "panel",
      },
      { gives: "editor", tree: false, covers: false, width: 0 },
    ],
    [
      "stays beside a side panel that holds work at 650 px",
      {
        ...both,
        space: 650,
        share: null,
        wantsTree: true,
        panel: 352,
        panelHoldsWork: true,
      },
      { gives: null, tree: false, covers: true, width: 298 },
    ],
    [
      "covers also the place of the side panel at 464 px",
      {
        ...both,
        space: 464,
        share: null,
        wantsTree: true,
        panel: 352,
      },
      { gives: "panel", tree: false, covers: true, width: 464 },
    ],
    [
      "gives way to a side panel that was opened last at 464 px",
      {
        ...both,
        space: 464,
        share: null,
        wantsTree: true,
        panel: 352,
        openedLast: "panel",
      },
      { gives: "editor", tree: false, covers: false, width: 0 },
    ],
    [
      "stays beside a side panel that holds work at 464 px",
      {
        ...both,
        space: 464,
        share: null,
        wantsTree: true,
        panel: 352,
        panelHoldsWork: true,
      },
      { gives: null, tree: false, covers: true, width: 112 },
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
