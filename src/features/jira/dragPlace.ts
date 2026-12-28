export type Point = { x: number; y: number };
export type Box = { left: number; right: number; top: number; bottom: number };

/** So near to an edge, and as far beyond it, what is in there scrolls. */
const EDGE = 40;
/** Pixels in a second, at the edge itself. */
const FASTEST = 900;

const isIn = ({ x, y }: Point, { left, right, top, bottom }: Box): boolean =>
  x >= left && x < right && y >= top && y < bottom;

/**
 * Which of the `parts` is under the pointer, or -1. They can go on outside of the
 * `whole`, where something else lies over them.
 */
export const placeAt = (point: Point, whole: Box, parts: Box[]): number =>
  isIn(point, whole) ? parts.findIndex((part) => isIn(point, part)) : -1;

/** How far it scrolls in this time while the pointer is at this place. */
export function edgeStep(
  at: number,
  from: number,
  to: number,
  ms: number,
): number {
  const edge = Math.min(EDGE, (to - from) / 3);
  const isFar = at < from - EDGE || at > to + EDGE;
  if (edge <= 0 || isFar) return 0;
  const start = from + edge;
  const end = to - edge;
  const beyond = at < start ? at - start : at > end ? at - end : 0;
  const speed = Math.min(1, Math.abs(beyond) / edge) * FASTEST;
  // A part of a pixel is no step at all in WebKit.
  return Math.sign(beyond) * Math.ceil((speed * ms) / 1000);
}
