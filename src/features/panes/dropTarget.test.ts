import { describe, expect, it } from "vitest";
import { nearestEdge } from "./dropTarget";

describe("nearestEdge", () => {
  const box = { left: 100, top: 100, width: 400, height: 200 };
  it.each([
    [110, 200, "left"],
    [490, 200, "right"],
    [300, 110, "top"],
    [300, 290, "bottom"],
    [280, 160, "top"],
  ])("%i,%i is nearest to %s", (x, y, edge) => {
    expect(nearestEdge(x, y, box)).toBe(edge);
  });
});
