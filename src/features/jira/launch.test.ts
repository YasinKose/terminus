import { toast } from "sonner";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  resetClaudeResumeForTests,
  setClaudeApi,
} from "@/features/claude/resume";
import {
  resetAttentionForTests,
  useAttentionStore,
} from "@/features/notifications/attention";
import { createTerminalLeaf, type PaneNode } from "@/features/panes/model";
import { parseRoot } from "@/features/panes/parseRoot";
import { collectTerminals } from "@/features/panes/tree";
import { useProjectStore } from "@/features/projects/projectStore";
import * as actions from "@/features/sessions/sessionActions";
import {
  resetSessionMemoryForTests,
  setSessionMemoryApi,
  useSessionMemory,
  type JiraLink,
} from "@/features/sessions/sessionMemory";
import { useSettingsStore } from "@/features/settings/settingsStore";
import * as live from "@/features/terminal/liveSession";
import {
  resetTerminalStoreForTests,
  useTerminalStore,
} from "@/features/terminal/terminalStore";
import {
  getDefaultTerminalRuntimeRegistryIfInitialized,
  resetDefaultTerminalRuntimeRegistryForTests,
} from "@/features/terminal/runtime";
import { useUiStore } from "@/features/ui/uiStore";
import { useWorkspaceStore } from "@/features/workspaces/workspaceStore";
import i18n from "@/i18n";
import type { ProjectRecord, WorkspaceRecord } from "@/lib/tauri/contracts";
import type { PtyApi, PtyEventHandler, PtySessionState } from "@/lib/tauri/pty";
import type { WorkspaceApi } from "@/lib/tauri/workspaces";
import { executeClose, stopTerminal } from "@/stores/executeClose";
import { fakeClaudeApi } from "@/test/claudeApi";
import {
  CLAUDE_ID,
  fakeJiraApi,
  jiraContext,
  jiraError,
  SITE,
} from "@/test/jiraApi";
import { stubTerminal } from "@/test/terminalRuntime";
import {
  issueId,
  resetJiraStoreForTests,
  setJiraApi,
  useJiraStore,
} from "./jiraStore";
import { launchIssue, stopWaiting } from "./launch";
import { NEW_DRAFT } from "./prompt";

const link: JiraLink = { site: SITE, key: "ABC-1", title: "Refund twice" };
const other: JiraLink = { site: SITE, key: "ABC-2", title: "Slow list" };
const TEXT = "Do ABC-1";
const OLD = "old";

const project = (id: string, last: string | null): ProjectRecord => ({
  id,
  canonicalPath: `/work/${id}`,
  displayName: id,
  color: "#2DD4BF",
  lastActiveWorkspaceId: last,
  createdAt: 1,
  updatedAt: 1,
});
const workspace = (
  id: string,
  projectId: string,
  root: PaneNode | null,
): WorkspaceRecord => ({
  id,
  projectId,
  name: id,
  rootJson: root ? JSON.stringify(root) : null,
  activePaneId: root?.id ?? null,
  position: 0,
  createdAt: 1,
  updatedAt: 1,
});

const saveSetting = vi.fn(async (_key: string, _value: unknown) => undefined);
const saveWorkspace = vi.fn(async (record: WorkspaceRecord) => record);
const addTerminal = vi.spyOn(actions, "addTerminal");
const showSession = vi.spyOn(actions, "showSession");
const findRealSession = live.findLiveSession;
let api: ReturnType<typeof fakeJiraApi>;
/** The shells that were started in a terminal, and the one that runs. */
let shells: Record<string, { launches: number; shell: number }>;

const memory = () => useSessionMemory.getState();
const jira = () => useJiraStore.getState();
const terminal = () => useTerminalStore.getState();
const leaves = (id: string) =>
  collectTerminals(
    parseRoot(useWorkspaceStore.getState().getWorkspace(id)?.rootJson),
  );
/** Those that were opened here, in the order in which they came. */
const opened = () =>
  useWorkspaceStore
    .getState()
    .workspaces.flatMap(({ id }) => leaves(id))
    .filter(({ id }) => id !== OLD && id !== "b");
const settle = (ms = 0) => vi.advanceTimersByTimeAsync(ms);

/** What the pane of a new terminal does once it is drawn. */
async function runShell(id = opened().at(-1)!.id): Promise<string> {
  stubTerminal(id, () => undefined);
  shells[id] = { launches: 1, shell: 100 + Object.keys(shells).length };
  terminal().ensureSession(id, "shop");
  terminal().markRunning(id, "/work/shop");
  await settle();
  return id;
}

/** A start whose answer comes when the test says so. */
function startLater() {
  let answer: (claude: string) => void = () => undefined;
  let fail: (error: unknown) => void = () => undefined;
  api.start.mockImplementationOnce(
    () =>
      new Promise((resolve, reject) => {
        answer = resolve;
        fail = reject;
      }),
  );
  return {
    answer: async () => {
      answer(CLAUDE_ID);
      await settle();
    },
    fail: async (error: unknown) => {
      fail(error);
      await settle();
    },
  };
}

/** Watched at once, so that no failure counts as one that nobody hears of. */
function launch(
  issue = link,
  { projectId = "shop", previous = null as string | null } = {},
) {
  const result: { error?: Error; isDone: boolean } = { isDone: false };
  void launchIssue(issue, projectId, `Do ${issue.key}`, previous)
    .catch((error: Error) => (result.error = error))
    .finally(() => (result.isDone = true));
  return result;
}

const ptyApi = {
  closePty: async () => undefined,
  sessionCwd: async () => "/work/shop",
} as Partial<PtyApi> as PtyApi;
const close = (sessionId: string) =>
  executeClose(
    {
      kind: "terminal",
      sessionId,
      workspaceId: "w1",
      projectId: "shop",
      title: "",
    },
    { ptyApi },
  );

beforeEach(() => {
  vi.useFakeTimers();
  shells = {};
  vi.spyOn(live, "findLiveSession").mockImplementation((runtime) => {
    const known = shells[runtime?.sessionId ?? ""];
    return known
      ? ({
          launches: () => known.launches,
          shell: () => known.shell,
          settled: async () => undefined,
        } as Partial<live.LiveSession> as live.LiveSession)
      : null;
  });
  addTerminal.mockClear();
  showSession.mockClear();
  saveSetting.mockReset().mockResolvedValue(undefined);
  saveWorkspace.mockReset().mockImplementation(async (record) => record);
  resetTerminalStoreForTests();
  resetAttentionForTests();
  resetSessionMemoryForTests();
  setSessionMemoryApi({ saveSetting });
  resetClaudeResumeForTests();
  setClaudeApi(fakeClaudeApi());
  resetJiraStoreForTests();
  api = fakeJiraApi();
  setJiraApi(api);
  useJiraStore.setState({
    context: jiraContext(),
    drafts: {
      "ABC-1": { ...NEW_DRAFT, note: "Mind the tests" },
      "ABC-2": NEW_DRAFT,
    },
  });
  const workspaceApi = {
    saveWorkspace,
    saveTwoWorkspaces: async (first: WorkspaceRecord, second: WorkspaceRecord) => [
      first,
      second,
    ],
    ensureDefaultWorkspace: async (projectId: string) =>
      workspace("fresh", projectId, null),
    setLastActiveWorkspace: async (projectId: string, id: string) =>
      project(projectId, id),
  } as Partial<WorkspaceApi> as WorkspaceApi;
  useProjectStore.getState().setApi(workspaceApi);
  useWorkspaceStore.getState().setApi(workspaceApi);
  useSettingsStore.setState({ jiraFolders: {} });
  useSettingsStore.getState().setApi({
    saveProfile: async (profile) => profile,
    deleteProfile: async () => undefined,
    saveSetting,
  });
  useProjectStore.setState({
    projects: [project("shop", "w1"), project("blog", "w2"), project("new", null)],
    activeProjectId: "shop",
  });
  useUiStore.setState({
    jira: {},
    keptEmpty: {},
    closingWorkspaces: [],
    quitting: false,
  });
  useWorkspaceStore.setState({
    activeWorkspaceId: "w1",
    workspaces: [
      { ...workspace("w1", "shop", createTerminalLeaf(OLD)), initialized: true },
      { ...workspace("w2", "blog", createTerminalLeaf("b")), initialized: false },
    ],
  });
});
afterEach(async () => {
  await vi.runAllTimersAsync();
  vi.useRealTimers();
  vi.mocked(live.findLiveSession).mockRestore();
  resetDefaultTerminalRuntimeRegistryForTests();
  useWorkspaceStore.setState({ workspaces: [], activeWorkspaceId: null });
  useProjectStore.setState({ projects: [], activeProjectId: null });
});

describe("a start", () => {
  it("links only observed launches", async () => {
    const start = startLater();
    const launched = launch();
    await settle();
    const id = await runShell();
    expect(leaves("w1").map((leaf) => [leaf.id, leaf.initialCwd])).toContainEqual(
      [id, "/work/shop"],
    );
    expect(showSession).toHaveBeenCalledExactlyOnceWith(id);
    expect(api.start).toHaveBeenCalledExactlyOnceWith(id, "shop", "ABC-1", TEXT);
    // Claude can ask there for minutes whether the folder is trusted.
    await settle(9 * 60_000);
    expect(memory().entries[id]?.jira).toBeUndefined();
    expect(jira().starting[issueId(link)]).toMatchObject({ terminal: id });
    expect(saveSetting).not.toHaveBeenCalled();

    await start.answer();

    expect(launched).toEqual({ isDone: true });
    expect(addTerminal).toHaveBeenCalledTimes(1);
    expect(memory().entries[id]).toEqual({ jira: link });
    expect(memory().entries[id]?.autoResume).toBeUndefined();
    expect(jira().starting).toEqual({});
    // At once, and nothing of the issue but this.
    expect(saveSetting).toHaveBeenCalledWith("sessionMemory", {
      [id]: { jira: link },
    });
  });

  it("clears what was written for Claude, and keeps the folder", async () => {
    launch();
    await settle();
    await runShell();
    expect(jira().drafts).toEqual({ "ABC-2": NEW_DRAFT });
    expect(useSettingsStore.getState().jiraFolders).toEqual({
      [`${SITE}/ABC`]: "shop",
    });
  });

  it("leaves a folder that was chosen for another issue meanwhile", async () => {
    const start = startLater();
    const folders = () => useSettingsStore.getState().jiraFolders;
    const choose = (id: string) =>
      useSettingsStore.getState().setJiraFolder(SITE, "ABC", id);
    await choose("shop");
    launch();
    await settle();
    await runShell();
    await choose("blog");
    await start.answer();
    expect(folders()).toEqual({ [`${SITE}/ABC`]: "blog" });
    // One whose project is gone is no choice any more.
    await choose("gone");
    launch(other);
    await settle();
    await runShell();
    expect(folders()).toEqual({ [`${SITE}/ABC`]: "shop" });
  });

  it("links an issue without a title that can be seen", async () => {
    launch({ ...link, title: "\u200b \u200d" });
    await settle();
    const id = await runShell();
    expect(memory().entries[id]?.jira).toEqual({ ...link, title: "ABC-1" });
  });

  it("leaves what is written for the same key on another site", async () => {
    const start = startLater();
    launch();
    await settle();
    const id = await runShell();
    useJiraStore.setState({
      context: jiraContext(2, "https://other.atlassian.net"),
    });
    await start.answer();
    expect(memory().entries[id]?.jira).toEqual(link);
    expect(jira().drafts["ABC-1"]?.note).toBe("Mind the tests");
  });

  it("does not wait for the disk", async () => {
    saveSetting.mockRejectedValue(new Error("disk full"));
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const launched = launch();
    await settle();
    const id = await runShell();
    expect(launched).toEqual({ isDone: true });
    expect(memory().entries[id]?.jira).toEqual(link);
    expect(jira().starting).toEqual({});
    saveSetting.mockResolvedValue(undefined);
  });

  it("begins once, however often it is asked for", async () => {
    const start = startLater();
    launch();
    const second = launch();
    await settle();
    expect(second).toEqual({ isDone: true });
    await runShell();
    expect(launch()).toEqual({ isDone: false });
    await settle();
    expect(addTerminal).toHaveBeenCalledTimes(1);
    expect(api.start).toHaveBeenCalledTimes(1);
    await start.answer();
  });

  it("does not hold up another issue", async () => {
    const start = startLater();
    launch();
    await settle();
    const first = await runShell();
    launch(other);
    await settle();
    const second = await runShell();
    expect(memory().entries[second]?.jira).toEqual(other);
    expect(memory().entries[first]).toBeUndefined();
    expect(Object.keys(jira().starting)).toEqual([issueId(link)]);
    await start.answer();
    expect(memory().entries[first]?.jira).toEqual(link);
  });

  it("goes to another project, and shows the terminal there", async () => {
    launch(link, { projectId: "blog" });
    await settle();
    await runShell();
    expect(leaves("w2").at(-1)?.initialCwd).toBe("/work/blog");
    expect(leaves("w1")).toHaveLength(1);
    expect(useWorkspaceStore.getState().activeWorkspaceId).toBe("w2");
    expect(useUiStore.getState().jira).toBeNull();
  });

  it("makes a workspace where there is none, with this terminal alone", async () => {
    let isKept: boolean | undefined;
    const stop = useWorkspaceStore.subscribe(({ activeWorkspaceId }) => {
      // An empty one that is shown would start a terminal by itself.
      if (activeWorkspaceId !== "fresh") return;
      isKept ??= useUiStore.getState().keptEmpty.fresh;
    });
    launch(link, { projectId: "new" });
    await settle();
    stop();
    expect(isKept).toBe(true);
    const id = await runShell();
    expect(leaves("fresh").map((leaf) => leaf.id)).toEqual([id]);
    expect(memory().entries[id]?.jira).toEqual(link);
  });
});

describe("a start that fails", () => {
  it.each([
    ["JIRA_START_UNCONFIRMED", /not seen/],
    ["JIRA_START_INPUT", /typed something/],
    ["JIRA_START_BUSY", /not ready/],
    ["SESSION_NOT_FOUND", /not ready/],
    ["JIRA_START_SHELL", /another profile/],
    ["JIRA_START_FOLDER", /folder of the project/],
    ["JIRA_START_FILE", /could not be saved/],
    ["JIRA_START_TEXT", /cannot be sent/],
    ["JIRA_PROCESS", /not seen/],
    ["DATABASE", /acli said DATABASE/],
  ])("says why after %s, and keeps the text and the old link", async (code, reason) => {
    memory().linkIssue(OLD, link, null);
    api.start.mockRejectedValue(jiraError(code));
    const launched = launch(link, { previous: OLD });
    await settle();
    const id = await runShell();

    expect(launched.error?.message).toMatch(reason);
    expect(jira().failed[issueId(link)]).toEqual({
      reason: launched.error?.message,
      terminal: id,
    });
    expect(jira().drafts["ABC-1"]?.note).toBe("Mind the tests");
    expect(memory().entries[OLD]?.jira).toEqual(link);
    expect(memory().entries[id]?.jira).toBeUndefined();
    expect(jira().starting).toEqual({});
    // It shows why, so it stays.
    expect(leaves("w1").map((leaf) => leaf.id)).toEqual([OLD, id]);
  });

  it("forgets the reason with the next try", async () => {
    api.start.mockRejectedValueOnce(jiraError("JIRA_START_INPUT"));
    launch();
    await settle();
    await runShell();
    expect(jira().failed[issueId(link)]).toBeDefined();
    launch();
    expect(jira().failed).toEqual({});
    await settle();
    await runShell();
    expect(jira().failed).toEqual({});
  });

  it("forgets the reason once Claude works where the issue is", async () => {
    memory().linkIssue(OLD, link, null);
    api.start.mockRejectedValue(jiraError("JIRA_START_INPUT"));
    launch(link, { previous: OLD });
    await settle();
    await runShell();
    const failed = () => jira().failed[issueId(link)];
    // Nobody looks at the issue meanwhile.
    useUiStore.setState({ jira: null });
    const says = (state: "failed" | "working") =>
      useAttentionStore.setState({
        programs: { [OLD]: { state, message: null, since: 1 } },
      });
    terminal().ensureSession(OLD, "shop");
    terminal().markRunning(OLD);
    says("failed");
    terminal().setForegroundProcessTitle(OLD, "Claude Code");
    // It does nothing there, so the issue can still be given again.
    expect(failed()).toBeDefined();
    says("working");
    expect(failed()).toBeUndefined();
    terminal().setForegroundProcessTitle(OLD, null);
    expect(failed()).toBeUndefined();
    expect(jira().drafts["ABC-1"]?.note).toBe("Mind the tests");

    // It works there already when the next start fails.
    terminal().setForegroundProcessTitle(OLD, "Claude Code");
    const launched = launch(link, { previous: OLD });
    await settle();
    await runShell();
    expect(launched.error?.message).toMatch(/typed something/);
    expect(failed()).toBeUndefined();
  });

  it("waits for no shell without end", async () => {
    const launched = launch();
    await settle();
    await settle(19_000);
    expect(launched.isDone).toBe(false);
    await settle(1_000);
    expect(launched.error?.message).toMatch(/not ready/);
    expect(api.start).not.toHaveBeenCalled();
  });

  it("types nothing in a shell that is not the first one there", async () => {
    const launched = launch();
    await settle();
    const id = opened().at(-1)!.id;
    stubTerminal(id, () => undefined);
    shells[id] = { launches: 2, shell: 7 };
    terminal().ensureSession(id, "shop");
    terminal().markRunning(id);
    await settle();
    expect(launched.error?.message).toMatch(/not ready/);
    expect(api.start).not.toHaveBeenCalled();
  });

  it("makes no link with another shell than the one that Claude was in", async () => {
    const start = startLater();
    const launched = launch();
    await settle();
    const id = await runShell();
    shells[id] = { launches: 2, shell: 999 };
    await start.answer();
    expect(launched.error?.message).toMatch(/not ready/);
    expect(memory().entries[id]?.jira).toBeUndefined();
    expect(jira().drafts["ABC-1"]).toBeDefined();
  });

  it.each([
    [
      "the disk is full",
      () => void saveWorkspace.mockRejectedValue(new Error("disk full")),
      "shop",
    ],
    [
      "its workspace is just being closed",
      () => useUiStore.setState({ closingWorkspaces: ["w1"] }),
      "shop",
    ],
    ["the project is gone", () => undefined, "gone"],
  ])("says in one sentence that no terminal opened: %s", async (_, prepare, projectId) => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    warn.mockClear();
    for (const [language, reason] of [
      ["en", "No terminal could be opened. Try again."],
      ["tr", "Terminal açılamadı. Yeniden deneyin."],
    ]) {
      await i18n.changeLanguage(language);
      prepare();
      const launched = launch(link, { projectId });
      await settle();
      expect(launched.error?.message).toBe(reason);
      expect(jira().failed[issueId(link)]).toEqual({ reason, terminal: null });
      expect(jira().starting).toEqual({});
      // What went wrong is there for who looks for it.
      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining("no terminal"),
        expect.any(Error),
      );
      warn.mockClear();
    }
    expect(api.start).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  it("tells it in the language of Terminus", async () => {
    await i18n.changeLanguage("tr");
    api.start.mockRejectedValue(jiraError("JIRA_START_INPUT"));
    const launched = launch();
    await settle();
    await runShell();
    expect(launched.error?.message).toMatch(/terminale bir şey yaz/);
  });
});

describe("while Claude starts", () => {
  it("close wins", async () => {
    const start = startLater();
    const launched = launch();
    await settle();
    const closedId = await runShell();
    await close(closedId);

    // The issue is free at once, whenever Rust answers.
    const again = startLater();
    const second = launch();
    await settle();
    const next = await runShell();
    expect(api.start).toHaveBeenCalledTimes(2);

    await start.answer();
    expect(launched).toEqual({ isDone: true });
    expect(memory().entries[closedId]).toBeUndefined();
    expect(memory().entries[next]).toBeUndefined();
    // The second one has the issue now.
    expect(jira().starting[issueId(link)]).toMatchObject({ terminal: next });
    expect(jira().drafts["ABC-1"]).toBeDefined();
    await again.answer();
    expect(second).toEqual({ isDone: true });
    expect(memory().entries[next]?.jira).toEqual(link);
  });

  it.each([
    ["closed", (id: string) => close(id)],
    ["stopped", (id: string) => stopTerminal(id, { ptyApi })],
    [
      "closed with its workspace",
      async (id: string) => {
        useUiStore.getState().startClosing(["w1"]);
        terminal().markClosing(id);
      },
    ],
  ])("says nothing to who has %s it", async (_, end) => {
    const start = startLater();
    const launched = launch();
    await settle();
    const id = await runShell();
    const ended = end(id);
    await settle(1000);
    await ended;
    await start.fail(jiraError("JIRA_START_UNCONFIRMED"));
    expect(launched).toEqual({ isDone: true });
    expect(jira().failed).toEqual({});
    expect(jira().starting).toEqual({});
    expect(memory().entries[id]?.jira).toBeUndefined();
    expect(jira().drafts["ABC-1"]).toBeDefined();
    useUiStore.setState({ closingWorkspaces: [] });
  });

  it("linked work follows the leaf", async () => {
    const start = startLater();
    launch();
    await settle();
    const id = await runShell();
    await actions.moveSession(id, "w2");
    expect(leaves("w2").map((leaf) => leaf.id)).toContain(id);
    await actions.hideSession(id);
    await start.answer();
    expect(memory().entries[id]?.jira).toEqual(link);
    // Another conversation, or none, in the same terminal.
    memory().remember(id, { claude: CLAUDE_ID });
    memory().remember(id, { claude: undefined });
    expect(memory().entries[id]).toEqual({ jira: link });
  });

  it("gives the issue again to a new terminal, and the old one goes on", async () => {
    memory().linkIssue(OLD, link, null);
    terminal().ensureSession(OLD, "shop");
    terminal().markRunning(OLD);
    const start = startLater();
    launch(link, { previous: OLD });
    await settle();
    const newId = await runShell();
    expect(memory().entries[OLD]?.jira).toEqual(link);
    expect(memory().entries[newId]?.jira).toBeUndefined();
    await start.answer();
    expect(memory().entries[newId]?.jira).toEqual(link);
    expect(memory().entries[OLD]).toBeUndefined();
    expect(terminal().sessions[OLD]?.status).toBe("running");
    expect(leaves("w1").map((leaf) => leaf.id)).toContain(OLD);
  });

  it("says so when Claude runs but another terminal has got the issue", async () => {
    const warning = vi.spyOn(toast, "warning");
    const start = startLater();
    const launched = launch();
    await settle();
    const id = await runShell();
    terminal().setTitle(id, "Refunds");
    memory().linkIssue(OLD, link, null);
    await start.answer();
    expect(launched).toEqual({ isDone: true });
    expect(memory().entries[OLD]?.jira).toEqual(link);
    expect(warning).toHaveBeenCalledExactlyOnceWith(
      "ABC-1 could not be linked to its terminal",
      expect.objectContaining({
        description: expect.stringContaining("Refunds"),
      }),
    );
    expect(jira().failed).toEqual({});
    warning.mockRestore();
  });

  describe("and the user does not wait for it any more", () => {
    /** The first start, given up once its terminal is open. */
    const giveUp = async () => {
      const start = startLater();
      const launched = launch();
      await settle();
      const id = await runShell();
      stopWaiting(link);
      expect(jira().starting).toEqual({});
      expect(jira().drafts["ABC-1"]?.note).toBe("Mind the tests");
      expect(leaves("w1").map((leaf) => leaf.id)).toContain(id);
      return { start, launched, id };
    };

    it("still links the issue when Claude runs after all", async () => {
      const { start, launched, id } = await giveUp();
      await start.answer();
      expect(launched).toEqual({ isDone: true });
      expect(memory().entries[id]?.jira).toEqual(link);
      expect(jira().drafts["ABC-1"]).toBeUndefined();
    });

    it("keeps what they have written since", async () => {
      const { start, id } = await giveUp();
      const since = { ...NEW_DRAFT, note: "Something else" };
      jira().setDraft("ABC-1", since);
      await start.answer();
      expect(memory().entries[id]?.jira).toEqual(link);
      expect(jira().drafts["ABC-1"]).toEqual(since);
    });

    it("leaves the issue to the terminal that has got it since", async () => {
      const warning = vi.spyOn(toast, "warning");
      const { start, id } = await giveUp();
      const second = launch();
      await settle();
      const next = await runShell();
      expect(memory().entries[next]?.jira).toEqual(link);
      expect(second).toEqual({ isDone: true });

      await start.answer();
      expect(memory().entries[next]?.jira).toEqual(link);
      expect(memory().entries[id]?.jira).toBeUndefined();
      expect(warning).toHaveBeenCalledExactlyOnceWith(
        "ABC-1 could not be linked to its terminal",
        expect.anything(),
      );
      warning.mockRestore();
    });

    it("says nothing when it fails, also not at the next start", async () => {
      const { start, launched } = await giveUp();
      const again = startLater();
      launch();
      await settle();
      const next = await runShell();
      await start.fail(jiraError("JIRA_START_UNCONFIRMED"));
      expect(launched).toEqual({ isDone: true });
      expect(jira().failed).toEqual({});
      expect(jira().starting[issueId(link)]).toMatchObject({ terminal: next });
      await again.answer();
      expect(memory().entries[next]?.jira).toEqual(link);
    });
  });

  it("waits with the link until it is known whether Terminus quits", async () => {
    const warning = vi.spyOn(toast, "warning");
    const start = startLater();
    const launched = launch();
    await settle();
    const id = await runShell();
    useUiStore.getState().setQuitting(true);
    await memory().freeze();
    await start.answer();
    expect(launched.isDone).toBe(false);
    expect(memory().entries[id]?.jira).toBeUndefined();
    // The user had written something that would have been lost.
    memory().thaw();
    useUiStore.getState().setQuitting(false);
    await settle();
    expect(launched).toEqual({ isDone: true });
    expect(memory().entries[id]?.jira).toEqual(link);
    expect(warning).not.toHaveBeenCalled();
    warning.mockRestore();
  });

  it("asks Jira nothing", async () => {
    launch();
    await settle();
    await runShell();
    expect(api.check).not.toHaveBeenCalled();
    expect(api.list).not.toHaveBeenCalled();
    expect(api.issue).not.toHaveBeenCalled();
  });
});

/** The other tests say themselves which shell runs. Here the terminal does. */
describe("with the shell of a real terminal", () => {
  function openShell(id: string) {
    stubTerminal(id, () => undefined);
    let emit: PtyEventHandler = () => undefined;
    let answer = () => undefined as void;
    const start: PtyApi["openPty"] = (request, onEvent) => {
      emit = onEvent;
      const state: PtySessionState = {
        sessionId: request.sessionId,
        lifecycle: "running",
        cwd: "/work/shop",
        cols: 80,
        rows: 24,
        foregroundProcessTitle: null,
      };
      return new Promise((resolve) => (answer = () => resolve(state)));
    };
    const pty: PtyApi = {
      openPty: start,
      restartPty: start,
      writePty: async () => undefined,
      ackPty: async () => undefined,
      resizePty: async () => undefined,
      closePty: async () => undefined,
      listPtyStates: async () => [],
      validateCwd: async (path) => path,
    };
    const runtime = getDefaultTerminalRuntimeRegistryIfInitialized()!.get(id)!;
    const session = live.getLiveSession(runtime, pty, { cols: 80, rows: 24 });
    terminal().ensureSession(id, "shop");
    return {
      session,
      /** Rust says that a shell runs before it answers that it is open. */
      started: async () => {
        emit({ event: "started", data: { sessionId: id, cwd: "/work/shop" } });
        await settle();
      },
      answered: async () => {
        answer();
        await settle();
      },
    };
  }
  const options = { projectId: "shop", initialCwd: "/work/shop" };

  beforeEach(() => {
    vi.mocked(live.findLiveSession).mockImplementation(findRealSession);
  });

  it("takes it for the same one from its first sign to the answer", async () => {
    const start = startLater();
    const launched = launch();
    await settle();
    const id = opened().at(-1)!.id;
    const shell = openShell(id);
    void shell.session.open(options);
    await shell.started();
    const number = shell.session.shell();
    // It is enough for Claude that the shell runs.
    expect(api.start).toHaveBeenCalledOnce();
    await shell.answered();
    expect(shell.session.shell()).toBe(number);
    await start.answer();
    expect(launched).toEqual({ isDone: true });
    expect(memory().entries[id]?.jira).toEqual(link);
  });

  it.each([
    ["was started again", true],
    ["took its place by itself", false],
  ])("makes no link when another one %s", async (_, isRestart) => {
    const start = startLater();
    const launched = launch();
    await settle();
    const id = opened().at(-1)!.id;
    const shell = openShell(id);
    void shell.session.open(options);
    await shell.started();
    await shell.answered();
    const number = shell.session.shell();
    if (isRestart) void shell.session.restart(options);
    await shell.started();
    if (isRestart) await shell.answered();
    expect(shell.session.shell()).not.toBe(number);
    await start.answer();
    expect(launched.error?.message).toMatch(/not ready/);
    expect(memory().entries[id]?.jira).toBeUndefined();
  });
});
