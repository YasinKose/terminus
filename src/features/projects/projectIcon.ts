import type { ProjectRecord, WorkspaceView } from "@/lib/tauri/contracts";
import { DEFAULT_PROJECT_COLOR } from "./projectStore";

const COLORS = [
  "#2dd4bf",
  "#60a5fa",
  "#c084fc",
  "#f472b6",
  "#fb923c",
  "#facc15",
  "#a3e635",
  "#818cf8",
];

/** Every project is created with the same colour, which tells nothing apart. */
export function projectColor({
  id,
  color,
}: Pick<ProjectRecord, "id" | "color">): string {
  if (color && color.toUpperCase() !== DEFAULT_PROJECT_COLOR) return color;
  let hash = 0;
  for (const letter of id) hash = (hash * 31 + letter.charCodeAt(0)) >>> 0;
  return COLORS[hash % COLORS.length]!;
}

/** Two letters: of the first two words, or the start of a single one. */
export function projectInitials(name: string): string {
  const words = name.split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  const letters =
    words.length > 1
      ? words.slice(0, 2).map((word) => Array.from(word)[0])
      : Array.from(words[0] ?? "?").slice(0, 2);
  return letters.join("").toUpperCase();
}

/** Where a terminal goes that is dropped on the project. */
export function lastWorkspaceOf(
  project: Pick<ProjectRecord, "id" | "lastActiveWorkspaceId">,
  workspaces: WorkspaceView[],
): string | null {
  const own = workspaces
    .filter(({ projectId }) => projectId === project.id)
    .sort((a, b) => a.position - b.position);
  return (
    own.find(({ id }) => id === project.lastActiveWorkspaceId)?.id ??
    own[0]?.id ??
    null
  );
}
