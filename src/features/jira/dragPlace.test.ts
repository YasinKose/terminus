import { describe, expect, it } from "vitest";
import { edgeStep, placeAt } from "./dragPlace";

const box = (left: number, width: number, top = 100, height = 600) => ({
  left,
  right: left + width,
  top,
  bottom: top + height,
});

describe("what is under the pointer", () => {
  const board = box(0, 500);
  const columns = [box(12, 200), box(222, 42), box(274, 400)];

  it("is the column there", () => {
    const at = (x: number, y = 300) => placeAt({ x, y }, board, columns);
    expect(at(100)).toBe(0);
    expect(at(222)).toBe(1);
    expect(at(450)).toBe(2);
    // Between two of them.
    expect(at(217)).toBe(-1);
  });

  it("is nothing of a column that lies outside of the board", () => {
    // It goes on there, behind the issue that is open.
    expect(placeAt({ x: 600, y: 300 }, board, columns)).toBe(-1);
    expect(placeAt({ x: 100, y: 50 }, board, columns)).toBe(-1);
    expect(placeAt({ x: 100, y: 720 }, board, columns)).toBe(-1);
  });
});

describe("near an edge", () => {
  const step = (at: number, ms = 10) => edgeStep(at, 100, 1100, ms);

  it("scrolls towards it, faster the nearer it is", () => {
    expect(step(600)).toBe(0);
    expect(step(141)).toBe(0);
    expect(step(1059)).toBe(0);
    expect(step(130)).toBeLessThan(0);
    expect(step(105)).toBeLessThan(step(130));
    expect(step(1095)).toBeGreaterThan(step(1070));
    expect(step(1070)).toBeGreaterThan(0);
    // As far in the same time, however often the screen is drawn.
    expect(step(1100, 20)).toBe(2 * step(1100, 10));
  });

  it("moves by whole pixels, or a slow one would not move at all", () => {
    expect(step(1061, 4)).toBe(1);
    expect(step(139, 4)).toBe(-1);
  });

  it("stops when the pointer is far from it again", () => {
    expect(step(1130)).toBe(step(1100));
    expect(step(1200)).toBe(0);
    expect(step(0)).toBe(0);
  });

  it("leaves room between the edges of what is small", () => {
    expect(edgeStep(50, 0, 100, 10)).toBe(0);
    expect(edgeStep(10, 0, 100, 10)).toBeLessThan(0);
    expect(edgeStep(0, 0, 0, 10)).toBe(0);
  });
});
