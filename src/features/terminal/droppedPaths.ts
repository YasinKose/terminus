import type { DesktopPlatform } from "@/platform/detection";

/** Characters a POSIX shell takes literally without quoting. */
const POSIX_SAFE = /[^\p{L}\p{N}\p{M}_\-.,:/@%+=]/gu;
// A line break in a file name would run the command line it is dropped into.
// eslint-disable-next-line no-control-regex
const CONTROL_CHARACTER = /[\u0000-\u001f\u007f-\u009f]/;

/** Text to insert for dropped files, quoted for the platform's shell. */
export function formatDroppedPaths(
  paths: string[],
  platform: DesktopPlatform,
): string {
  return paths
    .filter((path) => path && !CONTROL_CHARACTER.test(path))
    .map((path) => {
      const quoted =
        platform === "windows"
          ? /[^\w\-.:\\/]/.test(path)
            ? `"${path}"`
            : path
          : path.replace(POSIX_SAFE, "\\$&");
      return `${quoted} `;
    })
    .join("");
}
