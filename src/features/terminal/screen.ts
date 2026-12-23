import type { Terminal } from "@xterm/xterm";

/** One row of what a program has on the screen now. */
export type ScreenLine = {
  text: string;
  /** Without hints, which are drawn dim, as in an empty field. */
  plain: string;
};

/** Also when the user has scrolled up, or when no panel shows the terminal. */
export function readScreen({
  buffer: { active: buffer },
  cols,
  rows,
}: Pick<Terminal, "buffer" | "cols" | "rows">): ScreenLine[] {
  return Array.from({ length: rows }, (_, row) => {
    const line = buffer.getLine(buffer.baseY + row);
    let text = "";
    let plain = "";
    for (let x = 0; x < cols; x += 1) {
      const cell = line?.getCell(x);
      // The second half of a wide character.
      if (!cell || cell.getWidth() === 0) continue;
      const characters = cell.getChars() || " ";
      // A cursor that is drawn on the first letter of a hint is not dim.
      const isHint =
        cell.isDim() ||
        (cell.isInverse() && line?.getCell(x + cell.getWidth())?.isDim());
      text += characters;
      plain += isHint ? " " : characters;
    }
    return { text: text.trimEnd(), plain: plain.trimEnd() };
  });
}
