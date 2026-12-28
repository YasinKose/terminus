import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  resetClaudeResumeForTests,
  setClaudeApi,
} from "@/features/claude/resume";
import {
  signalAttention,
  useAttentionStore,
} from "@/features/notifications/attention";
import { createTerminalLeaf, type TerminalLeaf } from "@/features/panes/model";
import {
  resetSessionMemoryForTests,
  setSessionMemoryApi,
  useSessionMemory,
} from "@/features/sessions/sessionMemory";
import * as live from "@/features/terminal/liveSession";
import { isStopped, startAgain } from "@/features/terminal/stopped";
import {
  resetTerminalStoreForTests,
  useTerminalStore,
} from "@/features/terminal/terminalStore";
import { useUiStore } from "@/features/ui/uiStore";
import { terminalsIn } from "@/features/workspaces/layout";
import { useWorkspaceStore } from "@/features/workspaces/workspaceStore";
import type { ClaudeApi } from "@/lib/tauri/claude";
import type { WorkspaceRecord } from "@/lib/tauri/contracts";
import type { PtyApi } from "@/lib/tauri/pty";
import { fakeClaudeApi } from "@/test/claudeApi";
import {
  resetCloseRequestStoreForTests,
  type CloseRequest,
} from "./closeRequestStore";
import { executeClose, stopTerminal, stopWorkspace } from "./executeClose";

const A = "0b9d6a52-6c1e-4a53-9d0a-0f0c6f4f1a01";
const B = "0b9d6a52-6c1e-4a53-9d0a-0f0c6f4f1a02";
const order: string[] = [];
const closePty = vi.fn<PtyApi["closePty"]>();
const saveSetting =
  vi.fn<(key: string, value: unknown) => Promise<undefined>>();
const sessionOf = vi.fn<ClaudeApi["sessionOf"]>();
const registry = { delete: vi.fn() };
const ptyApi = {
  closePty,
  sessionCwd: vi.fn(async () => "/shop/api"),
} as Partial<PtyApi> as PtyApi;
const deps = { ptyApi, registry };

const memory = () => useSessionMemory.getState().entries.t1;
const session = () => useTerminalStore.getState().sessions.t1;
const terminals = () => terminalsIn(useWorkspaceStore.getState().workspaces);
const stop = () => stopTerminal("t1", deps);
const close = () =>
  executeClose(
    {
      kind: "terminal",
      sessionId: "t1",
      workspaceId: "w1",
      projectId: "p1",
      title: "Refunds",
    },
    deps,
  );
const quit = {
  kind: "application",
  terminalIds: [],
  projectCount: 1,
  workspaceCount: 1,
} satisfies CloseRequest;

function put(leaf: Partial<TerminalLeaf> = {}) {
  useWorkspaceStore.setState({
    workspaces: [
      {
        id: "w1",
        projectId: "p1",
        name: "Main",
        rootJson: JSON.stringify(createTerminalLeaf("t1", leaf)),
        activePaneId: "t1",
        position: 0,
        createdAt: 0,
        updatedAt: 0,
        initialized: true,
      },
    ],
    saveWorkspace: vi.fn(async (record: WorkspaceRecord) => {
      useWorkspaceStore.getState().upsertWorkspace(record);
      return { ...record, initialized: true };
    }),
  });
}

beforeEach(() => {
  vi.restoreAllMocks();
  vi.clearAllMocks();
  order.length = 0;
  resetTerminalStoreForTests();
  resetSessionMemoryForTests();
  resetClaudeResumeForTests();
  resetCloseRequestStoreForTests();
  useUiStore.setState({ closingWorkspaces: [], quitting: false });
  setClaudeApi(fakeClaudeApi({ sessionOf }));
  setSessionMemoryApi({ saveSetting });
  sessionOf.mockResolvedValue({ id: B, state: null, since: null, calls: [] });
  closePty.mockImplementation(async () => void order.push("ended"));
  saveSetting.mockImplementation(async () => void order.push("saved"));
  put();
  const store = useTerminalStore.getState();
  store.ensureSession("t1", "p1");
  store.markRunning("t1", "/shop");
  store.setForegroundProcessTitle("t1", "Claude Code");
  useSessionMemory.getState().remember("t1", { claude: A, title: "Refunds" });
});

describe("stopping a terminal", () => {
  it("keeps its place, its folder and the last session of its Claude", async () => {
    signalAttention("t1", "blocked");
    await stop();
    expect(order).toEqual(["saved", "ended"]);
    expect(memory()).toEqual({
      claude: B,
      title: "Refunds",
      stopped: true,
      cwd: "/shop/api",
    });
    expect(saveSetting).toHaveBeenLastCalledWith("sessionMemory", {
      t1: memory(),
    });
    expect(session()).toBeUndefined();
    expect(registry.delete).toHaveBeenCalledWith("t1");
    expect(terminals()).toEqual(["t1"]);
    expect(isStopped("t1")).toBe(true);
    expect(useAttentionStore.getState().waiting).toEqual({});
  });

  it("ends nothing when that could not be saved", async () => {
    saveSetting.mockRejectedValue(new Error("disk full"));
    await expect(stop()).rejects.toThrow("disk full");
    expect(closePty).not.toHaveBeenCalled();
    expect(session()?.status).toBe("running");
    expect(memory()).toEqual({ claude: B, title: "Refunds" });
  });

  it("knows its session still when it could not be ended", async () => {
    closePty.mockRejectedValue(new Error("stuck"));
    await expect(stop()).rejects.toThrow("stuck");
    expect(session()?.status).toBe("error");
    expect(memory()).toEqual({ claude: B, title: "Refunds" });
    // Else it would be stopped after a crash.
    expect(saveSetting).toHaveBeenLastCalledWith("sessionMemory", {
      t1: memory(),
    });
    expect(registry.delete).not.toHaveBeenCalled();
  });

  it("stays stopped when its shell did not start and cannot be ended", async () => {
    await stop();
    startAgain("t1", "p1");
    useTerminalStore
      .getState()
      .markError("t1", { code: "x", message: "x", recoverable: true });
    closePty.mockRejectedValue(new Error("stuck"));
    await expect(stop()).rejects.toThrow("stuck");
    expect(memory()).toMatchObject({ stopped: true, cwd: "/shop/api" });
  });

  it("does not start again while it is being stopped", async () => {
    resetTerminalStoreForTests();
    saveSetting.mockImplementation(async () => {
      startAgain("t1", "p1");
      return undefined;
    });
    await stop();
    expect(session()).toBeUndefined();
    expect(isStopped("t1")).toBe(true);
    startAgain("t1", "p1");
    expect(session()?.status).toBe("starting");
  });

  it("keeps the last known session when nobody can tell it now", async () => {
    sessionOf.mockResolvedValue(null);
    await stop();
    expect(memory()).toMatchObject({ claude: A, stopped: true });
  });

  it("only notes it for one that has not started yet", async () => {
    resetTerminalStoreForTests();
    closePty.mockRejectedValue({ code: "SESSION_NOT_FOUND", message: "gone" });
    sessionOf.mockRejectedValue(new Error("no session"));
    vi.mocked(ptyApi.sessionCwd!).mockRejectedValueOnce(new Error("no session"));
    useSessionMemory.getState().remember("t1", { autoResume: true });
    await stop();
    expect(memory()).toEqual({ claude: A, title: "Refunds", stopped: true });
    expect(isStopped("t1")).toBe(true);
  });

  it("ends a shell that only Rust knows of", async () => {
    // The page was loaded again, and the terminal was not on screen since.
    resetTerminalStoreForTests();
    await stop();
    expect(order).toEqual(["saved", "ended"]);
    expect(memory()?.claude).toBe(B);
  });

  it("does it once, however often it is asked", async () => {
    await Promise.all([stop(), stop()]);
    await stop();
    expect(closePty).toHaveBeenCalledOnce();
  });

  it("waits for a shell that is only starting", async () => {
    let started = () => {};
    const starting = new Promise<void>((resolve) => (started = resolve));
    vi.spyOn(live, "findLiveSession").mockReturnValue({
      settled: () => starting,
      shell: () => 1,
    } as Partial<live.LiveSession> as live.LiveSession);
    const stopping = stop();
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(order).toEqual([]);
    expect(memory()?.stopped).toBeUndefined();
    started();
    await stopping;
    expect(order).toEqual(["saved", "ended"]);
  });

  it("waits for a shell that starts while it looks", async () => {
    let started = () => {};
    const starting = new Promise<void>((resolve) => (started = resolve));
    const found = vi.spyOn(live, "findLiveSession").mockReturnValue(null);
    vi.mocked(ptyApi.sessionCwd!).mockImplementationOnce(async () => {
      found.mockReturnValue({
        settled: () => starting,
        shell: () => 1,
      } as Partial<live.LiveSession> as live.LiveSession);
      return "/shop/api";
    });
    const stopping = stop();
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(memory()?.stopped).toBeUndefined();
    started();
    await stopping;
    expect(isStopped("t1")).toBe(true);
  });

  it("leaves one alone that runs in tmux or is being closed", async () => {
    put({ tmuxSession: "work" });
    await stop();
    put();
    useUiStore.getState().startClosing(["w1"]);
    await stop();
    useWorkspaceStore.setState({ workspaces: [] });
    await stop();
    expect(closePty).not.toHaveBeenCalled();
    expect(memory()?.stopped).toBeUndefined();
  });

  it("is noted before the app quits", async () => {
    let answer: (value: null) => void = () => undefined;
    sessionOf.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
    const stopping = stop();
    const quitting = executeClose(quit, {
      ...deps,
      destroyWindow: async () => void order.push("quit"),
    });
    await new Promise((resolve) => setTimeout(resolve, 10));
    answer(null);
    await Promise.all([stopping, quitting]);
    expect(order).toEqual(["saved", "ended", "quit"]);
    expect(memory()?.stopped).toBe(true);
  });

  it("ends nothing once nothing can be noted any more", async () => {
    await useSessionMemory.getState().freeze();
    await stop();
    expect(closePty).not.toHaveBeenCalled();
  });
});

describe("a stopped terminal", () => {
  beforeEach(async () => {
    await stop();
    vi.clearAllMocks();
  });

  it("starts again only once it is wanted", () => {
    startAgain("t1", "p1");
    expect(session()?.status).toBe("starting");
    expect(isStopped("t1")).toBe(false);
    // A crash before its shell runs must not lose that it was stopped.
    expect(memory()?.stopped).toBe(true);
  });

  it("does not get a search that was asked for before", () => {
    useUiStore.getState().openTerminalSearch("t1");
    startAgain("t1", "p1");
    expect(useUiStore.getState().terminalSearch).toBeNull();
  });

  it("can be closed for good, without a shell to end", async () => {
    closePty.mockRejectedValue({ code: "SESSION_NOT_FOUND", message: "gone" });
    await close();
    expect(terminals()).toEqual([]);
    expect(memory()).toBeUndefined();
    expect(session()).toBeUndefined();
  });

  it("stays stopped when it could not be removed", async () => {
    useWorkspaceStore.setState({
      saveWorkspace: vi.fn(async () => {
        throw new Error("disk full");
      }),
    });
    await expect(close()).rejects.toThrow("disk full");
    expect(isStopped("t1")).toBe(true);
  });
});

it("closes for good after it has stopped, when both are asked", async () => {
  const stopping = stop();
  await Promise.all([stopping, close()]);
  expect(terminals()).toEqual([]);
  expect(memory()).toBeUndefined();
});

describe("stopping all terminals of a workspace", () => {
  const row = (id: string, leaves: TerminalLeaf[]) => ({
    id,
    projectId: "p1",
    name: id,
    rootJson: JSON.stringify({
      type: "split",
      id: `split-${id}`,
      direction: "row",
      children: leaves,
      sizes: leaves.map(() => 100 / leaves.length),
    }),
    activePaneId: null,
    position: 0,
    createdAt: 0,
    updatedAt: 0,
    initialized: true,
  });
  const marks = () =>
    Object.entries(useSessionMemory.getState().entries)
      .filter(([, { stopped }]) => stopped)
      .map(([id]) => id)
      .sort();
  const ended = () => closePty.mock.calls.map(([id]) => id).sort();
  const run = (id: string) => {
    useTerminalStore.getState().ensureSession(id, "p1");
    useTerminalStore.getState().markRunning(id, "/shop");
  };
  const leaf = (id: string, more: Partial<TerminalLeaf> = {}) =>
    createTerminalLeaf(id, more);

  beforeEach(() => {
    useWorkspaceStore.setState({
      workspaces: [
        row("w1", [
          leaf("t1"),
          leaf("t2", { hidden: true }),
          leaf("t3", { tmuxSession: "work" }),
          leaf("t4"),
        ]),
        row("w2", [leaf("t5"), leaf("t6")]),
      ],
    });
    ["t2", "t3", "t5"].forEach(run);
  });

  it("stops all, also hidden ones and one that never started, but not tmux", async () => {
    await stopWorkspace("w1", ["t1", "t2", "t3", "t4"], deps);
    expect(marks()).toEqual(["t1", "t2", "t4"]);
    expect(ended()).toEqual(["t1", "t2", "t4"]);
    expect(Object.keys(useTerminalStore.getState().sessions).sort()).toEqual([
      "t3",
      "t5",
    ]);
    expect(terminals()).toHaveLength(6);
  });

  it("leaves alone what the user was not asked about, or moved away", async () => {
    await stopWorkspace("w1", ["t1", "t5"], deps);
    expect(ended()).toEqual(["t1"]);
  });

  it("leaves one running that was moved away while it was looked at", async () => {
    let answer = () => {};
    sessionOf.mockImplementation(async () => {
      await new Promise<void>((resolve) => (answer = resolve));
      return { id: B, state: null, since: null, calls: [] };
    });
    const stopping = stopWorkspace("w1", ["t1", "t2"], deps);
    await vi.waitFor(() => expect(ended()).toEqual(["t2"]));
    const { workspaces } = useWorkspaceStore.getState();
    useWorkspaceStore.setState({
      workspaces: [
        row("w1", [leaf("t2", { hidden: true }), leaf("t4")]),
        row("w2", [leaf("t5"), leaf("t1")]),
        ...workspaces.slice(2),
      ],
    });
    answer();
    await stopping;
    expect(ended()).toEqual(["t2"]);
    expect(marks()).toEqual(["t2"]);
  });

  it("does not keep one from going on that is stopped already", async () => {
    useSessionMemory.getState().remember("t4", { stopped: true });
    const stopping = stopWorkspace("w1", ["t1", "t4"], deps);
    startAgain("t4", "p1");
    expect(useTerminalStore.getState().sessions.t4).toBeDefined();
    await stopping;
    expect(ended()).toEqual(["t1"]);
  });

  it("does nothing for a workspace that is gone", async () => {
    await stopWorkspace("w9", ["t1"], deps);
    expect(closePty).not.toHaveBeenCalled();
  });

  it("ends no program before all of it is saved", async () => {
    saveSetting.mockRejectedValue(new Error("disk full"));
    await expect(stopWorkspace("w1", ["t1", "t2", "t4"], deps)).rejects.toThrow(
      "disk full",
    );
    expect(closePty).not.toHaveBeenCalled();
    expect(marks()).toEqual([]);
  });

  it("stops the others when one cannot be ended", async () => {
    let end = () => {};
    closePty.mockImplementation(async (id) => {
      if (id === "t1") throw new Error("stuck");
      if (id === "t2") await new Promise<void>((resolve) => (end = resolve));
    });
    const failed = vi.fn();
    const stopping = stopWorkspace("w1", ["t1", "t2", "t4"], deps).catch(failed);
    await vi.waitFor(() => expect(session()?.status).toBe("error"));
    await vi.waitFor(() => expect(ended()).toEqual(["t1", "t2", "t4"]));
    // It says so when all others are done.
    expect(failed).not.toHaveBeenCalled();
    end();
    await stopping;
    expect(failed).toHaveBeenCalledExactlyOnceWith(new Error("stuck"));
    expect(marks()).toEqual(["t2", "t4"]);
    expect(session()?.status).toBe("error");
  });

  it("ends each only once, however often it is asked", async () => {
    await Promise.all([
      stopWorkspace("w1", ["t1", "t2"], deps),
      stopWorkspace("w1", ["t1", "t2"], deps),
    ]);
    expect(ended()).toEqual(["t1", "t2"]);
  });
});
