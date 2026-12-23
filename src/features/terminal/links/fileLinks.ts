import type { ILink, ILinkProvider, Terminal } from "@xterm/xterm";
import { readLine } from "../bufferLine";
import { findPaths, withoutOverlaps, type FilePath } from "./filePaths";

/** A file that exists, with the place in it that was named. */
export type FilePlace = { path: string; line?: number; column?: number };

export type FileLinkHandlers = {
  /** For each text the file that it names. */
  find: (paths: string[]) => Promise<(string | null)[]>;
  activate: (event: MouseEvent, place: FilePlace) => void;
  hover: (event: MouseEvent, place: FilePlace) => void;
  leave: () => void;
};

/** The file of a link that a program made, such as `ls --hyperlink`. */
export function parseFileUrl(url: string): FilePlace | null {
  try {
    const { protocol, pathname, hash } = new URL(url);
    if (protocol !== "file:") return null;
    const line = /^#L?(\d{1,7})/.exec(hash)?.[1];
    return {
      // "/C:/shop" is C:/shop.
      path: decodeURIComponent(pathname).replace(/^\/(?=[A-Za-z]:\/)/, ""),
      line: line ? Number(line) : undefined,
    };
  } catch {
    return null;
  }
}

/** Underlines what names a file that exists. */
export function createFileLinks(
  term: Terminal,
  handlers: FileLinkHandlers,
): ILinkProvider {
  let asked = 0;
  return {
    provideLinks(row, callback) {
      asked += 1;
      const question = asked;
      const line = readLine(term.buffer.active, row - 1);
      const paths = line ? findPaths(line.text) : [];
      if (!line || paths.length === 0) {
        callback(undefined);
        return;
      }
      // Output can replace it at any time, also after it was looked up.
      const isShown = () =>
        readLine(term.buffer.active, row - 1)?.text === line.text;
      const link = (path: FilePath & { file: string }): ILink => {
        const place = { path: path.file, line: path.line, column: path.column };
        return {
          range: line.range(path.start, path.end),
          text: line.text.slice(path.start, path.end),
          activate(event) {
            if (isShown()) handlers.activate(event, place);
          },
          hover: (event) => handlers.hover(event, place),
          leave: handlers.leave,
        };
      };
      handlers
        .find(paths.map(({ path }) => path))
        // Without an answer the text is just text.
        .catch((): (string | null)[] => [])
        .then((files) => {
          // The mouse is over another line now, which has its own answer.
          if (question !== asked) return;
          const existing = paths.flatMap((path, index) => {
            const file = files[index];
            return file ? [{ ...path, file }] : [];
          });
          const links = (withoutOverlaps(existing) as typeof existing).map(link);
          callback(links.length > 0 && isShown() ? links : undefined);
        });
    },
  };
}
