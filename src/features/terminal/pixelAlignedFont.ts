/** xterm floors the cell width, so aim slightly above the whole pixel. */
const FLOOR_MARGIN = 0.01;

/**
 * xterm cuts the cell down to whole device pixels, which squeezes the letters
 * together. When that would lose half a pixel or more, returns the slightly
 * larger size whose letters fill the next whole pixel; otherwise `fontSize`.
 *
 * @param advance Width of one letter as a fraction of the font size.
 */
export function pixelAlignedFontSize(
  fontSize: number,
  advance: number,
  devicePixelRatio: number,
): number {
  const width = fontSize * advance * devicePixelRatio;
  if (!Number.isFinite(width) || width <= 0 || width % 1 < 0.5) {
    return fontSize;
  }
  return (Math.ceil(width) + FLOOR_MARGIN) / (advance * devicePixelRatio);
}

/** Letter width as a fraction of the font size; 0 when it cannot be measured. */
export function measureLetterAdvance(
  document: Document,
  fontFamily: string,
  fontWeight: number,
): number {
  const context = document.createElement("canvas").getContext("2d");
  if (!context) return 0;
  const SAMPLE_SIZE = 1000;
  context.font = `${fontWeight} ${SAMPLE_SIZE}px ${fontFamily}`;
  return context.measureText("W").width / SAMPLE_SIZE;
}
