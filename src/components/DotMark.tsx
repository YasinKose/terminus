import { useState } from "react";
import { cn } from "@/lib/utils/cn";

/** Five by five dots of 2 px with 1 px between them, sharp at 14 px. */
const SHAPES = {
  exclamation: ["..#..", "..#..", "..#..", ".....", "..#.."],
  check: [".....", "....#", "...#.", "#.#..", ".#..."],
  cross: ["#...#", ".#.#.", "..#..", ".#.#.", "#...#"],
  diamond: ["..#..", ".#.#.", "#...#", ".#.#.", "..#.."],
  lines: ["####.", ".....", "###..", ".....", "#...."],
  dash: [".....", ".....", ".###.", ".....", "....."],
  points: [".....", ".....", "#.#.#", ".....", "....."],
  square: [".....", ".###.", ".###.", ".###.", "....."],
  bars: [".....", ".#.#.", ".#.#.", ".#.#.", "....."],
} as const;

export type DotShape = keyof typeof SHAPES | "working";

const ALL = Array<string>(5).fill("#####");

function dots(rows: readonly string[]): string {
  return rows
    .flatMap((row, y) =>
      [...row].map((dot, x) =>
        dot === "#" ? `M${x * 3} ${y * 3 + 1}a1 1 0 1 0 2 0a1 1 0 1 0-2 0` : "",
      ),
    )
    .join("");
}

const GRID = dots(ALL);
const LIT = Object.fromEntries(
  Object.entries(SHAPES).map(([name, rows]) => [name, dots(rows)]),
) as Record<keyof typeof SHAPES, string>;

/**
 * The one sign for how something goes. While it works, a light runs around the
 * square. The words that say the same belong to whoever draws it.
 */
export function DotMark({
  shape,
  className,
}: {
  shape: DotShape;
  className?: string;
}) {
  return (
    <span
      aria-hidden
      data-shape={shape}
      className={cn("relative inline-block size-[14px] shrink-0", className)}
    >
      <svg viewBox="0 0 14 14" fill="currentColor" className="block size-full">
        <path d={GRID} opacity={0.16} />
        {shape === "working" ? null : <path d={LIT[shape]} />}
      </svg>
      {shape === "working" ? <Light /> : null}
    </span>
  );
}

/** Only turned, so that many of them cost nothing: nothing is drawn again. */
function Light() {
  // Those that begin at different times still go around together.
  const [delay] = useState(() => `-${Math.round(performance.now()) % 1200}ms`);
  return (
    <span className="dot-mark-ring absolute inset-0 overflow-hidden">
      <span
        className="dot-mark-light absolute -inset-[3px]"
        style={{ animationDelay: delay }}
      />
    </span>
  );
}
