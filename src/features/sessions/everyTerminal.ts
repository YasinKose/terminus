import type { TerminalLeaf } from "@/features/panes/model";
import { parseRoot } from "@/features/panes/parseRoot";
import { collectTerminals } from "@/features/panes/tree";
import { useProjectStore } from "@/features/projects/projectStore";
import { useWorkspaceStore } from "@/features/workspaces/workspaceStore";
import type { ProjectRecord, WorkspaceView } from "@/lib/tauri/contracts";
import { useSessionMemory } from "./sessionMemory";
import { currentSessionTitle } from "./sessionTitle";

export type KnownTerminal = {
  sessionId: string;
  title: string;
  /** Its project and workspace. */
  place: string;
  /** Its session of Claude Code, if it has one. */
  claude?: string;
  leaf: TerminalLeaf;
  workspace: WorkspaceView;
  project?: ProjectRecord;
};

/** Every terminal, also hidden ones, those of the open project first. */
export function listTerminals(): KnownTerminal[] {
  const { projects, activeProjectId } = useProjectStore.getState();
  const memory = useSessionMemory.getState().entries;
  const isElsewhere = (projectId: string) =>
    Number(projectId !== activeProjectId);
  return [...useWorkspaceStore.getState().workspaces]
    .sort((a, b) => isElsewhere(a.projectId) - isElsewhere(b.projectId))
    .flatMap((workspace) => {
      const project = projects.find(({ id }) => id === workspace.projectId);
      const place = [project?.displayName, workspace.name];
      return collectTerminals(parseRoot(workspace.rootJson)).map((leaf) => ({
        sessionId: leaf.id,
        title: currentSessionTitle(leaf),
        place: place.filter(Boolean).join(" › "),
        claude: memory[leaf.id]?.claude,
        leaf,
        workspace,
        project,
      }));
    });
}
