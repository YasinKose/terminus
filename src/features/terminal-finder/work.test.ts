import { renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  resetClaudeResumeForTests,
  setClaudeApi,
} from "@/features/claude/resume";
import { createTerminalLeaf } from "@/features/panes/model";
import { useProjectStore } from "@/features/projects/projectStore";
import {
  resetSessionMemoryForTests,
  useSessionMemory,
} from "@/features/sessions/sessionMemory";
import * as runtime from "@/features/terminal/runtime";
import {
  resetTerminalStoreForTests,
  useTerminalStore,
} from "@/features/terminal/terminalStore";
import { useWorkspaceStore } from "@/features/workspaces/workspaceStore";
import type { ClaudeApi, ClaudeMentions } from "@/lib/tauri/claude";
import { findWork, LOOK_UP_MS, names, useWork, workIn } from "./work";

const findMentions = vi.fn<ClaudeApi["findMentions"]>();
const findText = vi.fn<ClaudeApi["findText"]>();
const always = () => true;
/** What the terminals have printed. */
let printed: Record<string, string[]>;

beforeEach(() => {
  findMentions.mockReset().mockResolvedValue({});
  resetSessionMemoryForTests();
  resetTerminalStoreForTests();
  findText.mockReset().mockResolvedValue({});
  const api: Partial<ClaudeApi> = { findMentions, findText };
  setClaudeApi(api as ClaudeApi);
  printed = {};
  vi.spyOn(
    runtime,
    "getDefaultTerminalRuntimeRegistryIfInitialized",
  ).mockReturnValue({
    get: (id: string) => ({
      findText: (_text: string, limit: number) => ({
        matches: (printed[id] ?? []).slice(0, limit).map((line) => ({ line })),
      }),
    }),
  } as unknown as ReturnType<
    typeof runtime.getDefaultTerminalRuntimeRegistryIfInitialized
  >);
  useProjectStore.setState({ activeProjectId: "shop", projects: [] });
  useWorkspaceStore.setState({
    activeWorkspaceId: "w-a",
    workspaces: ["a", "b", "c", "d", "e"].map((id, position) => ({
      id: `w-${id}`,
      projectId: "shop",
      name: id,
      rootJson: JSON.stringify(createTerminalLeaf(id)),
      activePaneId: id,
      position,
      createdAt: 0,
      updatedAt: 0,
      initialized: true,
    })),
  });
});
afterEach(() => {
  resetClaudeResumeForTests();
  vi.restoreAllMocks();
});

const mention = (
  asked: number | null,
  told: number | null = null,
): ClaudeMentions => ({
  asked: asked === null ? null : { text: "asked", fromUser: true, at: asked },
  told: told === null ? null : { text: "told", fromUser: false, at: told },
  last: { text: "last", fromUser: false, at: 99 },
});

it("knows the name of work in a request", () => {
  expect(workIn("ABC-123 ne durumda?")).toBe("ABC-123");
  expect(workIn("what about (wp2-7)?")).toBe("wp2-7");
  expect(workIn("ÖDEME-12'yi bitirdin mi")).toBe("ÖDEME-12");
  for (const text of ["", "the vpn work", "2026-12", "A-1", "abc-123x", "utf-", "ABCDEFGHIJKL-1"]) {
    expect(workIn(text)).toBeNull();
  }
});

it("is not misled by names that only look like work", () => {
  expect(workIn("utf-8 hatası vardı, ABC-123 ne durumda?")).toBe("ABC-123");
  expect(workIn("GPT-5 ile yaptığım abc-12")).toBe("abc-12");
  expect(workIn("claude-opus-5 and sha-256")).toBeNull();
  expect(workIn("SHAPE-12")).toBe("SHAPE-12");
});

it("does not take other work for it", () => {
  expect(names("feat/abc-123-login", "ABC-123")).toBe(true);
  expect(names("ABC-1234, then ABC-123", "abc-123")).toBe(true);
  expect(names("ABC-1234", "ABC-123")).toBe(false);
  expect(names("XABC-123", "ABC-123")).toBe(false);
  // A Mac can keep the accents of a folder as separate characters.
  expect(names("/work/ödeme-12-login".normalize("NFD"), "ÖDEME-12")).toBe(true);
});

it("finds it by name first, then by what the user and Claude said, then in the output", async () => {
  useSessionMemory.setState({
    entries: { a: { claude: "s-a" }, b: { claude: "s-b" }, c: { claude: "s-c" }, d: { claude: "s-d" } },
  });
  findMentions.mockResolvedValue({
    "s-a": mention(10),
    "s-b": mention(5, 20),
    "s-c": mention(1),
    "s-d": mention(null, 30),
  });
  useTerminalStore.getState().ensureSession("c", "shop");
  useTerminalStore.getState().setCwd("c", "/work/ABC-123-login");
  printed = { b: ["ABC-123"], d: ["ABC-1234"], e: ["* ABC-123 log"] };
  expect(await findWork("ABC-123", always)).toEqual([
    { sessionId: "c", evidence: "named", said: expect.objectContaining({ text: "last" }) },
    { sessionId: "b", evidence: "discussed", said: expect.objectContaining({ text: "told" }) },
    { sessionId: "a", evidence: "discussed", said: expect.objectContaining({ text: "last" }) },
    { sessionId: "d", evidence: "discussed", said: expect.objectContaining({ text: "told" }) },
    { sessionId: "e", evidence: "printed", said: null },
  ]);
});

it("does not look for sessions when there are none", async () => {
  expect(await findWork("ABC-123", always)).toEqual([]);
  expect(findMentions).not.toHaveBeenCalled();
});

it("tells the newest thing that can be about it", async () => {
  useSessionMemory.setState({
    entries: Object.fromEntries(
      ["a", "b", "c", "d"].map((id) => [id, { claude: `s-${id}` }]),
    ),
  });
  const at = (asked: number, told: number | null, last: number) => {
    const found = mention(asked, told);
    return { ...found, last: { ...found.last!, at: last } };
  };
  findMentions.mockResolvedValue({
    // Named last by Claude, which went on with something else.
    "s-a": at(10, 20, 30),
    // The user came back to it, and Claude has answered.
    "s-b": at(20, 10, 30),
    "s-c": at(20, 10, 10),
    // Claude has only finished what was before.
    "s-d": at(20, null, 10),
  });
  const said = async () =>
    Object.fromEntries(
      (await findWork("ABC-123", always)).map(({ sessionId, said }) => [
        sessionId,
        said?.text,
      ]),
    );
  expect(await said()).toEqual({ a: "told", b: "last", c: "asked", d: "asked" });

  const found = at(20, 10, 30);
  const last = { ...found.last, text: "DEF-34 is done" };
  findMentions.mockResolvedValue({ "s-a": { ...found, last } });
  expect(await said()).toEqual({ a: "asked" });
});

it("finds what a tool of Claude printed, and work behind many other lines", async () => {
  useSessionMemory.setState({ entries: { a: { claude: "s-a" } } });
  const others = Array.from({ length: 200 }, (_, n) => `ABC-12${n % 10} log`);
  printed = {
    a: ["git checkout -b feat/ABC-12"],
    e: [...others, "done ABC-12"],
  };
  const places = await findWork("ABC-12", always);
  expect(places).toEqual([
    { sessionId: "a", evidence: "printed", said: null },
    { sessionId: "e", evidence: "printed", said: null },
  ]);
});

it("still looks elsewhere when the conversations cannot be read", async () => {
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  useSessionMemory.setState({ entries: { a: { claude: "s-a" } } });
  findMentions.mockRejectedValue(new Error("no"));
  useTerminalStore.getState().ensureSession("c", "shop");
  useTerminalStore.getState().setCwd("c", "/work/ABC-123-login");
  expect(await findWork("ABC-123", always)).toEqual([
    { sessionId: "c", evidence: "named", said: null },
  ]);
});

it("gives up when nobody waits for it any more", async () => {
  useSessionMemory.setState({ entries: { a: { claude: "s-a" } } });
  printed = { e: ["ABC-123"] };
  expect(await findWork("ABC-123", () => false)).toEqual([]);

  // A newer search ends the one that still reads the conversations.
  findMentions.mockReset().mockReturnValue(new Promise(() => undefined));
  const { rerender, unmount } = renderHook(({ text }) => useWork(text), {
    initialProps: { text: "ABC-1" },
  });
  rerender({ text: "ABC-12" });
  await waitFor(() => expect(findMentions).toHaveBeenCalledTimes(1), {
    timeout: LOOK_UP_MS * 5,
  });
  expect(findText).not.toHaveBeenCalled();
  unmount();
  expect(findText).toHaveBeenCalledExactlyOnceWith(expect.any(Number), [], "");
  expect(findText.mock.calls[0]![0]).toBeGreaterThan(
    findMentions.mock.calls[0]![0],
  );
});

it("finds a stopped terminal by the folder that it was in", async () => {
  useSessionMemory.setState({
    entries: { c: { stopped: true, cwd: "/trees/ABC-123" } },
  });
  const found = await findWork("ABC-123", always);
  expect(found?.map(({ sessionId }) => sessionId)).toEqual(["c"]);
});
