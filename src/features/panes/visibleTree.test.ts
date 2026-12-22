import { describe, expect, it } from "vitest";
import { createTerminalLeaf, type PaneNode, type SplitContainer } from "./model";
import { parseRoot } from "./parseRoot";
import {
  appendPane,
  collectTerminalIds,
  collectVisibleIds,
  findNeighborPane,
  resizeVisibleSplit,
  setInitialCwd,
  setPaneHidden,
  visibleTree,
} from "./tree";

const leaf = (id: string, hidden = false) =>
  createTerminalLeaf(id, { initialCwd: "/tmp", ...(hidden ? { hidden } : {}) });

const row = (
  id: string,
  children: PaneNode[],
  sizes: number[],
): SplitContainer => ({ type: "split", id, direction: "row", children, sizes });

describe("hidden panes", () => {
  it("prunes hidden panes and the splits they leave empty, keeping ids", () => {
    const root = row(
      "s1",
      [leaf("a"), row("s2", [leaf("b", true)], [100]), leaf("c", true)],
      [40, 40, 20],
    );
    const visible = visibleTree(root) as SplitContainer;
    expect(visible.id).toBe("s1");
    expect(visible.children.map(({ id }) => id)).toEqual(["a"]);
    expect(visible.sizes).toEqual([40]);
    expect(collectVisibleIds(root)).toEqual(["a"]);
    expect(collectTerminalIds(root)).toEqual(["a", "b", "c"]);
  });

  it("has nothing to draw when every pane is hidden", () => {
    expect(visibleTree(leaf("a", true))).toBeNull();
    expect(visibleTree(row("s1", [leaf("a", true)], [100]))).toBeNull();
    expect(visibleTree(null)).toBeNull();
  });

  it("returns a pane to its old place", () => {
    const root = row("s1", [leaf("a"), leaf("b"), leaf("c")], [20, 50, 30]);
    const hidden = setPaneHidden(root, "b", true);
    if (!hidden.ok) throw new Error(hidden.error);
    expect(collectVisibleIds(hidden.value)).toEqual(["a", "c"]);
    const shown = setPaneHidden(hidden.value, "b", false);
    if (!shown.ok) throw new Error(shown.error);
    expect(shown.value).toEqual(root);
  });

  it("refuses to hide something that is not a terminal", () => {
    expect(setPaneHidden(row("s1", [leaf("a")], [100]), "s1", true).ok).toBe(
      false,
    );
    expect(setPaneHidden(leaf("a"), "gone", true).ok).toBe(false);
  });

  it("skips hidden panes when looking for a neighbour", () => {
    const root = row("s1", [leaf("a"), leaf("b", true), leaf("c")], [40, 20, 40]);
    expect(findNeighborPane(root, "a", "right")).toBe("c");
  });

  it("resizes visible panes without touching the share of hidden ones", () => {
    const root = row("s1", [leaf("a"), leaf("b", true), leaf("c")], [40, 20, 40]);
    const visible = visibleTree(root) as SplitContainer;
    const resized = resizeVisibleSplit(root, visible, [75, 25]);
    if (!resized.ok) throw new Error(resized.error);
    expect((resized.value as SplitContainer).sizes).toEqual([60, 20, 20]);
  });

  it("appends to an empty, single and split layout", () => {
    const first = appendPane(null, leaf("a", true), "s1");
    if (!first.ok) throw new Error(first.error);
    expect(first.value.id).toBe("a");
    const second = appendPane(first.value, leaf("b", true), "s1");
    if (!second.ok) throw new Error(second.error);
    const third = appendPane(second.value, leaf("c", true), "s-unused");
    if (!third.ok) throw new Error(third.error);
    expect(third.value.id).toBe("s1");
    expect(collectTerminalIds(third.value)).toEqual(["a", "b", "c"]);
    expect(appendPane(third.value, leaf("c"), "s2").ok).toBe(false);
  });

  it("stores the folder of a pane", () => {
    const stored = setInitialCwd(leaf("a", true), "a", "/work/shop");
    expect(stored).toMatchObject({
      ok: true,
      value: { hidden: true, initialCwd: "/work/shop" },
    });
  });
});

describe("parseRoot", () => {
  it("reads a saved layout and ignores a damaged one", () => {
    expect(parseRoot(JSON.stringify(leaf("a")))?.id).toBe("a");
    expect(parseRoot("{")).toBeNull();
    expect(parseRoot(null)).toBeNull();
  });
});
