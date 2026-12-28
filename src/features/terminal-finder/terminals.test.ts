import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  resetAttentionForTests,
  useAttentionStore,
} from "@/features/notifications/attention";
import { createTerminalLeaf, type PaneNode } from "@/features/panes/model";
import { useProjectStore } from "@/features/projects/projectStore";
import {
  resetSessionMemoryForTests,
  useSessionMemory,
} from "@/features/sessions/sessionMemory";
import {
  getDefaultTerminalRuntimeRegistry,
  resetDefaultTerminalRuntimeRegistryForTests,
} from "@/features/terminal/runtime";
import { useTerminalStore } from "@/features/terminal/terminalStore";
import { useUiStore } from "@/features/ui/uiStore";
import { useWorkspaceStore } from "@/features/workspaces/workspaceStore";
import { describeTerminals, folderInside, wordsOf } from "./terminals";

const countWords = vi.fn((words: string[]) => words.map(() => 2));

const workspace = (
  id: string,
  projectId: string,
  root: PaneNode,
  activePaneId: string,
) => ({
  id,
  projectId,
  name: `${id} area`,
  rootJson: JSON.stringify(root),
  activePaneId,
  position: 0,
  createdAt: 0,
  updatedAt: 0,
  initialized: true,
});

beforeEach(() => {
  resetSessionMemoryForTests();
  resetAttentionForTests();
  countWords.mockClear();
  const project = {
    color: "#fff",
    createdAt: 0,
    updatedAt: 0,
    lastActiveWorkspaceId: null,
  };
  useProjectStore.setState({
    activeProjectId: "shop",
    projects: [
      { ...project, id: "blog", displayName: "Blog", canonicalPath: "/w/blog" },
      { ...project, id: "shop", displayName: "Shop", canonicalPath: "/w/shop" },
    ],
  });
  useWorkspaceStore.setState({
    activeWorkspaceId: "w1",
    workspaces: [
      workspace("w2", "blog", createTerminalLeaf("c"), "c"),
      workspace(
        "w1",
        "shop",
        {
          type: "split",
          id: "split",
          direction: "row",
          sizes: [50, 50],
          children: [
            createTerminalLeaf("a", { titleOverride: "VPN" }),
            { ...createTerminalLeaf("b"), hidden: true },
          ],
        },
        "a",
      ),
    ],
  });
  const terminals = useTerminalStore.getState();
  terminals.ensureSession("a", "shop");
  terminals.ensureSession("b", "shop");
});
afterEach(() => {
  resetDefaultTerminalRuntimeRegistryForTests();
  useTerminalStore.setState({ sessions: {} });
});

it("takes the longest words of a request, each once", () => {
  expect(wordsOf("VPN sürecinin, vpn'in İŞİ: 42 ya")).toEqual([
    "sürecinin",
    "vpn",
    "işi",
  ]);
  expect(wordsOf("s\u0327irket")).toEqual(["şirket"]);
  expect(wordsOf("a b ??")).toEqual([]);
  expect(wordsOf(Array.from({ length: 30 }, (_, i) => `word${i}`).join(" "))).toHaveLength(12);
});

it("tells folders only as far as they are inside the project", () => {
  expect(folderInside("/w/shop/api/v2", "/w/shop")).toBe("api/v2");
  expect(folderInside("/w/shop", "/w/shop/")).toBe(".");
  expect(folderInside("/w/shop-2/api", "/w/shop")).toBe("…/api");
  expect(folderInside("C:\\w\\shop\\api", "C:\\w\\shop")).toBe("api");
  expect(folderInside("c:\\w\\Shop\\Api", "C:\\w\\shop")).toBe("Api");
  expect(folderInside("/w/Shop/api", "/w/shop")).toBe("…/api");
  expect(folderInside("/", "/w/shop")).toBe("…/");
  expect(folderInside("/srv/data", undefined)).toBe("…/data");
});

it("tells that one is stopped, and where it was", async () => {
  useTerminalStore.setState({ sessions: {} });
  useSessionMemory.setState({
    entries: { a: { claude: "claude-a", stopped: true, cwd: "/w/shop/api" } },
  });
  const [stopped, other] = await describeTerminals([]);
  expect(stopped).toMatchObject({
    state: "stopped",
    folder: "api",
    claudeId: "claude-a",
  });
  expect(other).toMatchObject({ state: "notStarted" });
  useSessionMemory.setState({ entries: {} });
});

it("says of none that it is on screen while Jira is over them", async () => {
  const onScreen = async () =>
    (await describeTerminals([]))
      .filter(({ current }) => current)
      .map(({ id }) => id);
  expect(await onScreen()).toEqual(["a"]);
  useUiStore.setState({ jira: {} });
  expect(await onScreen()).toEqual([]);
  // The finder shows one for a moment. The user is still in Jira.
  useUiStore.setState({ previewed: "c" });
  expect(await onScreen()).toEqual([]);
  useUiStore.setState({ jira: null, previewed: null });
});

it("describes every terminal, with counts instead of its output", async () => {
  useTerminalStore.setState((state) => ({
    sessions: {
      a: {
        ...state.sessions.a!,
        status: "running",
        cwd: "/w/shop/infra",
        foregroundProcessTitle: "Claude Code",
      },
      b: { ...state.sessions.b!, status: "running", unread: true },
    },
  }));
  useAttentionStore.setState({
    programs: {
      a: { state: "blocked", message: "Restart it?", since: 7 },
      b: { state: "failed", message: "The token of X expired", since: 8 },
    },
  });
  useSessionMemory.getState().remember("a", { claude: "claude-a" });
  const registry = getDefaultTerminalRuntimeRegistry(() => ({
    open: () => undefined,
    write: () => undefined,
    focus: () => undefined,
    fit: () => undefined,
    dispose: () => undefined,
    countWords,
  }));
  registry.acquire("a");

  const described = await describeTerminals(["vpn"]);
  expect(described).toEqual([
    {
      id: "a",
      title: "VPN",
      project: "Shop",
      workspace: "w1 area",
      folder: "infra",
      program: "Claude Code",
      state: "blocked",
      message: "Restart it?",
      since: 7,
      hidden: false,
      current: true,
      claudeId: "claude-a",
      hits: [2],
    },
    expect.objectContaining({
      id: "b",
      state: "failed",
      message: null,
      since: 8,
      hidden: true,
      current: false,
      claudeId: null,
      hits: [],
    }),
    expect.objectContaining({ id: "c", project: "Blog", state: "notStarted" }),
  ]);
  expect(countWords).toHaveBeenCalledExactlyOnceWith(["vpn"]);
});
