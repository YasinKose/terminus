import type { GitFileEntry } from "@/lib/tauri/git";

/** Each has its name in `git.status`. */
export type FileStatus =
  | "untracked"
  | "conflict"
  | "added"
  | "deleted"
  | "renamed"
  | "modified";

export function statusOf({
  status,
  untracked,
}: Pick<GitFileEntry, "status" | "untracked">): FileStatus {
  const raw = (status || "").toLowerCase();
  if (untracked || raw.includes("untracked") || raw === "?") return "untracked";
  if (raw.includes("conflict") || raw.includes("unmerged") || raw === "u") {
    return "conflict";
  }
  if (raw.includes("added") || raw.includes("new") || raw === "a") {
    return "added";
  }
  if (raw.includes("deleted") || raw === "d") return "deleted";
  if (raw.includes("renamed") || raw === "r") return "renamed";
  return "modified";
}

/** The colour of a letter with one of the tones below. */
export const STATUS_TEXT =
  "text-[color-mix(in_oklab,var(--tone)_65%,var(--foreground))]";

/** `box` is what stands behind the letter in the Git panel. */
export const STATUS_LOOK: Record<
  FileStatus,
  { letter: string; tone: string; box: string }
> = {
  untracked: {
    letter: "U",
    tone: "[--tone:var(--status-info)]",
    box: "bg-status-info/15 ring-status-info/25",
  },
  conflict: {
    letter: "C",
    tone: "[--tone:var(--status-danger)]",
    box: "bg-status-danger/15 ring-status-danger/30",
  },
  added: {
    letter: "A",
    tone: "[--tone:var(--status-success)]",
    box: "bg-status-success/15 ring-status-success/25",
  },
  deleted: {
    letter: "D",
    tone: "[--tone:var(--status-danger)]",
    box: "bg-status-danger/15 ring-status-danger/25",
  },
  renamed: {
    letter: "R",
    tone: "[--tone:var(--status-special)]",
    box: "bg-status-special/15 ring-status-special/25",
  },
  modified: {
    letter: "M",
    tone: "[--tone:var(--status-warning)]",
    box: "bg-status-warning/15 ring-status-warning/25",
  },
};
