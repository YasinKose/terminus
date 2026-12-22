import { describe, expect, it } from "vitest";
import { pixelAlignedFontSize } from "./pixelAlignedFont";

const MESLO = 1233 / 2048;
const cell = (size: number, dpr: number) => Math.floor(size * MESLO * dpr);

describe("pixelAlignedFontSize", () => {
  it("rounds the cell up instead of squeezing the letters", () => {
    const retina = pixelAlignedFontSize(13, MESLO, 2);
    expect(cell(13, 2)).toBe(15);
    expect(cell(retina, 2)).toBe(16);
    expect(retina).toBeCloseTo(13.3, 1);

    expect(cell(13, 1)).toBe(7);
    expect(cell(pixelAlignedFontSize(13, MESLO, 1), 1)).toBe(8);
  });

  it("keeps the chosen size when little is lost", () => {
    expect(pixelAlignedFontSize(14, MESLO, 1)).toBe(14);
    expect(pixelAlignedFontSize(15, 0.6, 2)).toBe(15);
  });

  it("keeps every size step visible", () => {
    for (const dpr of [1, 1.25, 1.5, 2]) {
      const sizes = Array.from({ length: 9 }, (_, i) =>
        pixelAlignedFontSize(12 + i, MESLO, dpr),
      );
      expect(sizes).toEqual([...new Set(sizes)].sort((a, b) => a - b));
    }
  });

  it("falls back to the chosen size when the font cannot be measured", () => {
    expect(pixelAlignedFontSize(13, 0, 2)).toBe(13);
    expect(pixelAlignedFontSize(13, Number.NaN, 2)).toBe(13);
  });
});
