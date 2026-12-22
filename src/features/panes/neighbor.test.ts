import { describe, expect, it } from "vitest";
import { createTerminalLeaf, type PaneNode } from "./model";
import { findNeighborPane } from "./tree";

const leaf = (id: string) => createTerminalLeaf(id);
const split = (
  direction: "row" | "column",
  sizes: number[],
  ...children: PaneNode[]
): PaneNode => ({ type: "split", id: children[0]!.id + direction, direction, sizes, children });

describe("findNeighborPane", () => {
  // a | b
  // a | c | d
  const root = split(
    "row",
    [50, 50],
    leaf("a"),
    split("column", [30, 70], leaf("b"), split("row", [40, 60], leaf("c"), leaf("d"))),
  );

  it("moves across nested splits", () => {
    expect(findNeighborPane(root, "b", "left")).toBe("a");
    expect(findNeighborPane(root, "b", "bottom")).toBe("d");
    expect(findNeighborPane(root, "d", "left")).toBe("c");
    expect(findNeighborPane(root, "d", "top")).toBe("b");
    expect(findNeighborPane(root, "c", "left")).toBe("a");
  });

  it("prefers the longest shared border", () => {
    expect(findNeighborPane(root, "a", "right")).toBe("c");
  });

  it("stays put at the outer edge or for unknown panes", () => {
    expect(findNeighborPane(root, "a", "left")).toBeNull();
    expect(findNeighborPane(root, "a", "top")).toBeNull();
    expect(findNeighborPane(root, "missing", "left")).toBeNull();
    expect(findNeighborPane(leaf("only"), "only", "right")).toBeNull();
  });
});
