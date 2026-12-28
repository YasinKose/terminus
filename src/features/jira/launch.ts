import { toast } from "sonner";
import { importTarget } from "@/features/claude/claudeImport";
import { findTerminal } from "@/features/notifications/findTerminal";
import { goToTerminal } from "@/features/notifications/goToTerminal";
import { useProjectStore } from "@/features/projects/projectStore";
import { addTerminal, showSession } from "@/features/sessions/sessionActions";
import {
  useSessionMemory,
  type JiraLink,
} from "@/features/sessions/sessionMemory";
import { currentSessionTitle } from "@/features/sessions/sessionTitle";
import { useSettingsStore } from "@/features/settings/settingsStore";
import { hasStarted } from "@/features/snippets/snippetStore";
import { findLiveSession } from "@/features/terminal/liveSession";
import { getDefaultTerminalRuntimeRegistryIfInitialized } from "@/features/terminal/runtime";
import { isBeingStopped, isStopped } from "@/features/terminal/stopped";
import { useTerminalStore } from "@/features/terminal/terminalStore";
import { useUiStore } from "@/features/ui/uiStore";
import { isClosing } from "@/features/workspaces/layout";
import { useWorkspaceStore } from "@/features/workspaces/workspaceStore";
import i18n from "@/i18n";
import { errorCode, errorMessage } from "@/lib/errors";
import type { ErrorPayload } from "@/lib/tauri/commands";
import type { WorkspaceView } from "@/lib/tauri/contracts";
import type { JiraTarget } from "@/lib/tauri/jira";
import { forgetFailure, noteFailure } from "./failures";
import { folderKey, projectOf } from "./folders";
import {
  getJiraApi,
  issueId,
  useJiraStore,
  type JiraStart,
} from "./jiraStore";
import type { JiraDraft } from "./prompt";

/** What the user is told, by the code of what went wrong. */
const REASONS = {
  JIRA_START_UNCONFIRMED: "unconfirmed",
  // Nobody knows whether anything was typed.
  JIRA_PROCESS: "unconfirmed",
  JIRA_START_INPUT: "input",
  JIRA_START_BUSY: "busy",
  SESSION_NOT_FOUND: "busy",
  JIRA_START_SHELL: "shell",
  JIRA_START_FOLDER: "folder",
  JIRA_START_FILE: "file",
  JIRA_START_TEXT: "text",
} as const;

function reasonOf(error: unknown, terminal: string | null): string {
  if (!terminal) {
    console.warn("no terminal could be opened for an issue", error);
    return i18n.t("jira.give.problem.terminal");
  }
  const code = errorCode(error) ?? "";
  return Object.hasOwn(REASONS, code)
    ? i18n.t(`jira.give.problem.${REASONS[code as keyof typeof REASONS]}`)
    : errorMessage(error);
}

const NOT_READY: ErrorPayload = {
  code: "JIRA_START_BUSY",
  message: "the terminal has not the shell that was started for it",
  recoverable: true,
};

/** Its terminal was closed, so nothing holds up the issue any more. */
export const isGone = (
  { terminal }: JiraStart,
  workspaces: WorkspaceView[],
): boolean => terminal !== null && !findTerminal(workspaces, terminal);

/** The user has closed or stopped it, and needs nobody to tell them so. */
function wasEnded(sessionId: string): boolean {
  const { workspaces } = useWorkspaceStore.getState();
  const found = findTerminal(workspaces, sessionId);
  const { status } = useTerminalStore.getState().sessions[sessionId] ?? {};
  return (
    !found ||
    isClosing(found.workspace.id) ||
    isStopped(sessionId) ||
    isBeingStopped(sessionId) ||
    status === "closing"
  );
}

async function openWorkspaceOf(projectId: string): Promise<string> {
  const known = importTarget(projectId);
  if (known) return known;
  // Its last workspace was closed; selecting the project makes a new one. That
  // is not to start a terminal by itself, as this one is about to come into it.
  const keepEmpty = () => {
    const { keptEmpty, keepWorkspaceEmpty } = useUiStore.getState();
    for (const { id, projectId: owner } of useWorkspaceStore.getState()
      .workspaces) {
      if (owner === projectId && !keptEmpty[id]) keepWorkspaceEmpty(id);
    }
  };
  const stop = useWorkspaceStore.subscribe(keepEmpty);
  try {
    await useProjectStore.getState().selectProject(projectId);
  } finally {
    stop();
  }
  const made = importTarget(projectId);
  if (!made) throw new Error(`no workspace in project: ${projectId}`);
  return made;
}

async function openTerminalIn(projectId: string): Promise<string> {
  const { projects } = useProjectStore.getState();
  const project = projects.find(({ id }) => id === projectId);
  if (!project) throw new Error(`project not found: ${projectId}`);
  const terminal = await addTerminal(await openWorkspaceOf(projectId), {
    leaf: { initialCwd: project.canonicalPath },
  });
  if (!terminal) throw new Error(`no terminal in project: ${projectId}`);
  return terminal;
}

const liveSessionOf = (sessionId: string) =>
  findLiveSession(
    getDefaultTerminalRuntimeRegistryIfInitialized()?.get(sessionId),
  );

/** The first shell of a new terminal, by its number. */
async function firstShell(sessionId: string): Promise<number> {
  const isRunning = await hasStarted(sessionId);
  const live = liveSessionOf(sessionId);
  if (!isRunning || live?.launches() !== 1) throw NOT_READY;
  return live.shell();
}

/**
 * While Terminus quits, nothing can be noted. As a rule the page goes with it,
 * but it can also stay: when the user would lose something, for example.
 */
function whenNotQuitting(): Promise<void> {
  return new Promise((resolve) => {
    if (!useUiStore.getState().quitting) return resolve();
    const stop = useUiStore.subscribe(({ quitting }) => {
      if (quitting) return;
      stop();
      resolve();
    });
  });
}

/** Claude works on it, and nothing at the issue leads there. */
function tellUnlinked(sessionId: string, { key }: JiraLink): void {
  const { workspaces } = useWorkspaceStore.getState();
  const leaf = findTerminal(workspaces, sessionId)?.leaf;
  if (!leaf) return;
  const name = currentSessionTitle(leaf);
  toast.warning(i18n.t("jira.give.unlinked", { key }), {
    description: i18n.t("jira.give.unlinkedText", { name }),
    action: {
      label: i18n.t("jira.work.go"),
      onClick: () => goToTerminal(sessionId),
    },
  });
}

const draftOf = (key: string) => useJiraStore.getState().drafts[key];

/**
 * What is left to do once a terminal has the issue. None of it can undo that.
 * `draft` is what the user had written when it was started.
 */
function finish(
  link: JiraLink,
  projectId: string,
  draft: JiraDraft | undefined,
): void {
  const { context, setDraft } = useJiraStore.getState();
  // The key can be that of another issue on the site that is connected by now,
  // and who has not waited can have written something else since.
  const isDone = context?.site === link.site && draftOf(link.key) === draft;
  if (isDone) setDraft(link.key, null);
  useSessionMemory
    .getState()
    .flush()
    .catch((error) =>
      // It is tried again by itself.
      console.warn("could not save which terminal has the issue", error),
    );
  // Only when it could not be saved as it was chosen: the user can have chosen
  // another one since, for the next issue.
  const project = projectOf(link.key);
  const { jiraFolders, setJiraFolder } = useSettingsStore.getState();
  const known = jiraFolders[folderKey(link.site, project)];
  const { projects } = useProjectStore.getState();
  if (projects.some(({ id }) => id === known)) return;
  setJiraFolder(link.site, project, projectId).catch((error) =>
    console.warn("could not save the folder of the issue", error),
  );
}

/**
 * The issue can be given again while it is still being started somewhere. That
 * goes on by itself: once Claude runs there, the issue belongs to that terminal,
 * unless it has another one by then.
 */
export function stopWaiting(issue: JiraTarget): void {
  useJiraStore.setState(({ starting }) => {
    const { [issueId(issue)]: _given, ...others } = starting;
    return { starting: others };
  });
}

/**
 * Opens a terminal in the folder of a project and starts Claude there with this
 * text. Once it runs, the issue belongs to that terminal and no longer to
 * `previous`, which goes on. That can take minutes, so nobody waits for it but
 * for a reason why it failed. A second call for the same issue does nothing.
 */
export async function launchIssue(
  link: JiraLink,
  projectId: string,
  text: string,
  previous: string | null,
): Promise<void> {
  const id = issueId(link);
  const { workspaces } = useWorkspaceStore.getState();
  const before = useJiraStore.getState().starting[id];
  if (before && !isGone(before, workspaces)) return;

  const draft = draftOf(link.key);
  let own: JiraStart = { terminal: null, since: Date.now() };
  const note = () =>
    useJiraStore.setState(({ starting }) => ({
      starting: { ...starting, [id]: own },
    }));
  forgetFailure(link);
  note();
  try {
    const terminal = await openTerminalIn(projectId);
    own = { ...own, terminal };
    note();
    await showSession(terminal);
    const shell = await firstShell(terminal);
    await getJiraApi().start(terminal, projectId, link.key, text);
    await whenNotQuitting();
    if (wasEnded(terminal)) return;
    if (liveSessionOf(terminal)?.shell() !== shell) throw NOT_READY;
    const { linkIssue } = useSessionMemory.getState();
    if (linkIssue(terminal, link, previous)) finish(link, projectId, draft);
    else tellUnlinked(terminal, link);
  } catch (error) {
    const { terminal } = own;
    if (terminal && wasEnded(terminal)) return;
    // Nobody waits for it any more.
    if (useJiraStore.getState().starting[id] !== own) return;
    const reason = reasonOf(error, terminal);
    noteFailure(link, { reason, terminal });
    throw new Error(reason);
  } finally {
    // Not that of the next start, once the terminal of this one was closed.
    useJiraStore.setState((state) => {
      const { [id]: current, ...others } = state.starting;
      return current === own ? { starting: others } : state;
    });
  }
}
