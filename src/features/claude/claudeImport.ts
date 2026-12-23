import { create } from "zustand";
import i18n from "@/i18n";
import { createTerminalLeaf } from "@/features/panes/model";
import { useProfileStore } from "@/features/profiles/profileStore";
import { lastWorkspaceOf } from "@/features/projects/projectIcon";
import { useProjectStore } from "@/features/projects/projectStore";
import { addHiddenTerminals } from "@/features/sessions/sessionActions";
import { useSessionMemory } from "@/features/sessions/sessionMemory";
import { useWorkspaceStore } from "@/features/workspaces/workspaceStore";
import type { ClaudeSession } from "@/lib/tauri/claude";
import type { ProfileRecord } from "@/lib/tauri/contracts";
import { getClaudeApi } from "./resume";

const PRESELECTED_MS = 7 * 24 * 60 * 60 * 1000;

type ClaudeImportState = {
  /** Claude Code was used on this computer; null until it is known. */
  available: boolean | null;
  /** The default profile then: it can name another folder for Claude. */
  checkedWith: ProfileRecord | null;
  /** The project whose sessions the user is choosing from. */
  projectId: string | null;
  sessions: ClaudeSession[] | null;
  /** They are being brought in; that cannot be stopped halfway. */
  saving: boolean;
};

const INITIAL: ClaudeImportState = {
  available: null,
  checkedWith: null,
  projectId: null,
  sessions: null,
  saving: false,
};

export const useClaudeImport = create<ClaudeImportState>(() => INITIAL);

const defaultProfile = () => useProfileStore.getState().getDefault();

let loads = 0;

/** Sessions that no terminal here has yet. */
async function load(projectId: string): Promise<ClaudeSession[]> {
  loads += 1;
  const own = loads;
  const checkedWith = defaultProfile();
  const { available, sessions } = await getClaudeApi().listSessions(projectId);
  // Another profile, with other sessions, can have become the default since.
  if (defaultProfile() !== checkedWith) return load(projectId);
  // A later answer knows better.
  if (own === loads) useClaudeImport.setState({ available, checkedWith });
  return missing(sessions);
}

function missing(sessions: ClaudeSession[]): ClaudeSession[] {
  const present = new Set(
    Object.values(useSessionMemory.getState().entries).map(
      ({ claude }) => claude,
    ),
  );
  return sessions.filter(({ id }) => !present.has(id));
}

/** Learns whether there is anything to import from at all. */
export async function checkClaude(projectId: string): Promise<void> {
  const { available, checkedWith } = useClaudeImport.getState();
  if (available === null || checkedWith !== defaultProfile()) {
    await load(projectId);
  }
}

let openings = 0;
let refreshes = 0;

export async function openClaudeImport(projectId: string): Promise<void> {
  if (useClaudeImport.getState().saving) return;
  openings += 1;
  const opening = openings;
  // It can be closed and opened again before the first answer comes.
  const isOpen = () =>
    opening === openings && useClaudeImport.getState().projectId === projectId;
  useClaudeImport.setState({ projectId, sessions: null });
  try {
    const sessions = await load(projectId);
    if (isOpen()) useClaudeImport.setState({ sessions });
  } catch (error) {
    if (!isOpen()) return;
    closeClaudeImport();
    throw error;
  }
}

/** Looks again: the user can have closed some of them elsewhere. */
export async function refreshClaudeImport(): Promise<void> {
  const { projectId, saving } = useClaudeImport.getState();
  if (!projectId || saving) return;
  refreshes += 1;
  const [opening, refresh] = [openings, refreshes];
  const sessions = await load(projectId);
  const now = useClaudeImport.getState();
  const isLatest = opening === openings && refresh === refreshes;
  if (isLatest && now.projectId === projectId && !now.saving) {
    useClaudeImport.setState({ sessions });
  }
}

/** Asks about a project that was just added, unless there is nothing to ask. */
export async function offerClaudeImport(projectId: string): Promise<void> {
  const before = openings;
  const sessions = await load(projectId);
  // The user can have gone elsewhere, or opened it in the meantime.
  const stillHere =
    before === openings &&
    useClaudeImport.getState().projectId === null &&
    useProjectStore.getState().activeProjectId === projectId;
  if (stillHere && sessions.some(({ running }) => !running)) {
    useClaudeImport.setState({ projectId, sessions });
  }
}

export function closeClaudeImport(): void {
  if (useClaudeImport.getState().saving) return;
  useClaudeImport.setState({ projectId: null, sessions: null });
}

export function preselected(sessions: ClaudeSession[], now: number): string[] {
  return sessions
    .filter(
      ({ running, updatedAt }) =>
        !running && now - updatedAt <= PRESELECTED_MS,
    )
    .map(({ id }) => id);
}

export function importTarget(projectId: string): string | null {
  const { activeWorkspaceId, getWorkspace, workspaces } =
    useWorkspaceStore.getState();
  if (
    activeWorkspaceId &&
    getWorkspace(activeWorkspaceId)?.projectId === projectId
  ) {
    return activeWorkspaceId;
  }
  const project = useProjectStore
    .getState()
    .projects.find(({ id }) => id === projectId);
  return project ? lastWorkspaceOf(project, workspaces) : null;
}

/** Ends them where they are open now; returns the ones that go on there. */
async function endElsewhere(
  sessions: ClaudeSession[],
): Promise<ClaudeSession[]> {
  const ended = await Promise.all(
    sessions.map(({ id, running }) =>
      running
        ? getClaudeApi()
            .endSession(id)
            .catch((error) => {
              console.warn("could not end a Claude session", error);
              return false;
            })
        : true,
    ),
  );
  return sessions.filter((_, index) => !ended[index]);
}

export type ClaudeImport = {
  added: number;
  /** Could not be ended where they are open now. */
  kept: ClaudeSession[];
};

/** Adds terminals that go on with these sessions once they are shown. */
export async function importClaudeSessions(
  projectId: string,
  chosen: ClaudeSession[],
): Promise<ClaudeImport> {
  const sessions = missing(chosen);
  if (sessions.length === 0 || useClaudeImport.getState().saving) {
    return { added: 0, kept: [] };
  }
  useClaudeImport.setState({ saving: true });
  try {
    await addSessions(projectId, sessions);
    // Only now: none is ended without a place where it goes on.
    return { added: sessions.length, kept: await endElsewhere(sessions) };
  } finally {
    useClaudeImport.setState({ saving: false });
  }
}

async function addSessions(
  projectId: string,
  sessions: ClaudeSession[],
): Promise<void> {
  if (!importTarget(projectId)) {
    // Its last workspace was closed; selecting the project makes a new one.
    await useProjectStore.getState().selectProject(projectId);
  }
  const workspaceId = importTarget(projectId);
  if (!workspaceId) throw new Error(`no workspace in project: ${projectId}`);
  const memory = useSessionMemory.getState();
  const leaves = sessions.map((session) => {
    const leaf = createTerminalLeaf(crypto.randomUUID(), {
      initialCwd: session.cwd,
      hidden: true,
    });
    const title = session.title ?? i18n.t("claude.untitled");
    memory.remember(leaf.id, {
      title: `Claude · ${title}`,
      claude: session.id,
      claudeTitle: title,
      autoResume: true,
    });
    return leaf;
  });
  try {
    // First: without it, these would be plain terminals after a restart.
    await memory.flush();
    await addHiddenTerminals(workspaceId, leaves);
  } catch (error) {
    for (const { id } of leaves) memory.forget(id);
    throw error;
  }
}

export function resetClaudeImportForTests(): void {
  useClaudeImport.setState(INITIAL);
}
