import type { IBuffer, IBufferRange } from "@xterm/xterm";

/** Nobody clicks on text that goes on for longer. */
const MAX_ROWS = 24;

export type BufferLine = {
  text: string;
  /** Cells of a part of the text, counted from 1 as links are. */
  range: (start: number, end: number) => IBufferRange;
};

/** The whole line that a row is part of, also when it is wrapped. */
export function readLine(buffer: IBuffer, row: number): BufferLine | null {
  if (!buffer.getLine(row)) return null;
  let first = row;
  while (first > 0 && buffer.getLine(first)?.isWrapped) {
    first -= 1;
    if (row - first >= MAX_ROWS) return null;
  }
  let text = "";
  const cells: { x: number; y: number; width: number }[] = [];
  for (let y = first; y - first < MAX_ROWS; y += 1) {
    const line = buffer.getLine(y);
    if (!line || (y > first && !line.isWrapped)) break;
    for (let x = 0; x < line.length; x += 1) {
      const cell = line.getCell(x);
      const width = cell?.getWidth() ?? 1;
      // The second half of a wide character.
      if (width === 0) continue;
      const characters = cell?.getChars() || " ";
      text += characters;
      for (let unit = 0; unit < characters.length; unit += 1) {
        cells.push({ x, y, width });
      }
    }
  }
  return {
    text: text.trimEnd(),
    range(start, end) {
      const from = cells[start]!;
      const to = cells[end - 1]!;
      return {
        start: { x: from.x + 1, y: from.y + 1 },
        end: { x: to.x + to.width, y: to.y + 1 },
      };
    },
  };
}
