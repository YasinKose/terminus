import type { IBuffer, IBufferCell } from "@xterm/xterm";

/**
 * Stands for one cell of an image in the text. The colour of the letter is the
 * number of the image; marks above it say which row and column of the image.
 * https://sw.kovidgoyal.net/kitty/graphics-protocol/#unicode-placeholders
 */
export const PLACEHOLDER = "\u{10EEEE}";

/** The marks for 0, 1, 2… in the order of that protocol, as hex ranges. */
const MARKS =
  "305 30d-30e 310 312 33d-33f 346 34a-34c 350-352 357 35b 363-36f 483-487 592-595 597-599 59c-5a1 5a8-5a9 5ab-5ac 5af 5c4 610-617 657-65b 65d-65e 6d6-6dc 6df-6e2 6e4 6e7-6e8 6eb-6ec 730 732-733 735-736 73a 73d 73f-741 743 745 747 749-74a 7eb-7f1 7f3 816-819 81b-823 825-827 829-82d 951 953-954 f82-f83 f86-f87 135d-135f 17dd 193a 1a17 1a75-1a7c 1b6b 1b6d-1b73 1cd0-1cd2 1cda-1cdb 1ce0 1dc0-1dc1 1dc3-1dc9 1dcb-1dcc 1dd1-1de6 1dfe 20d0-20d1 20d4-20d7 20db-20dc 20e1 20e7 20e9 20f0 2cef-2cf1 2de0-2dff a66f a67c-a67d a6f0-a6f1 a8e0-a8f1 aab0 aab2-aab3 aab7-aab8 aabe-aabf aac1 fe20-fe26 10a0f 10a38 1d185-1d189 1d1aa-1d1ad 1d242-1d244";

const MARK_VALUES = new Map<string, number>();
for (const range of MARKS.split(" ")) {
  const [first, last = first] = range.split("-").map((hex) => parseInt(hex, 16));
  for (let code = first!; code <= last!; code += 1) {
    MARK_VALUES.set(String.fromCodePoint(code), MARK_VALUES.size);
  }
}

export const isMark = (letter: string) => MARK_VALUES.has(letter);

/** A piece of one row of an image, side by side on the screen. */
export type Tile = {
  image: number;
  /** Where it is on the screen, in cells. */
  x: number;
  y: number;
  width: number;
  /** Which cells of the image it shows. */
  column: number;
  row: number;
};

/** The pieces of images in one row of the screen. */
export function readTiles(buffer: IBuffer, y: number, cols: number): Tile[] {
  const line = buffer.getLine(buffer.viewportY + y);
  const tiles: Tile[] = [];
  if (!line) return tiles;
  let cell: IBufferCell | undefined;
  let before: Tile | null = null;
  for (let x = 0; x < cols; x += 1) {
    cell = line.getCell(x, cell);
    const text = cell?.getChars();
    if (!cell || !text?.startsWith(PLACEHOLDER)) {
      before = null;
      continue;
    }
    const [, ...marks] = text;
    const [row, column, high] = marks.map((mark) => MARK_VALUES.get(mark));
    const low = cell.isFgRGB() || cell.isFgPalette() ? cell.getFgColor() : 0;
    const left: Tile | null =
      before && before.image % 0x1000000 === low ? before : null;
    // Marks that are left out go on from the cell to the left.
    const sameRow = left && (row ?? left.row) === left.row;
    const following = sameRow ? left.column + left.width : 0;
    const goesOn = sameRow && (column ?? following) === following;
    const next: Tile = {
      image:
        high === undefined && goesOn
          ? left.image
          : (high ?? 0) * 0x1000000 + low,
      x,
      y,
      width: 1,
      row: row ?? left?.row ?? 0,
      column: column ?? following,
    };
    if (goesOn && left.image === next.image) {
      left.width += 1;
    } else {
      tiles.push(next);
      before = next;
    }
  }
  return tiles;
}
