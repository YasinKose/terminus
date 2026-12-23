import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { toast } from "sonner";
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
import type { TextFindings } from "@/features/terminal/findText";
import {
  getDefaultTerminalRuntimeRegistry,
  resetDefaultTerminalRuntimeRegistryForTests,
} from "@/features/terminal/runtime";
import { useWorkspaceStore } from "@/features/workspaces/workspaceStore";
import type { ClaudeApi } from "@/lib/tauri/claude";
import { TerminalsSearchDialog } from "./TerminalsSearchDialog";

const showSession = vi.hoisted(() => vi.fn(async () => undefined));
vi.mock("@/features/sessions/sessionActions", () => ({ showSession }));

const findText = vi.fn<ClaudeApi["findText"]>();
const reveal = vi.fn();
const outputs: Record<string, TextFindings> = {};
const CLAUDE = "00000000-0000-4000-8000-000000000001";

const line = (text: string, row = 0) => ({
  line: text,
  start: text.toLowerCase().indexOf("refund"),
  length: 6,
  row,
});
const output = (texts: string[], wholeScreen = false): TextFindings => ({
  count: texts.length,
  matches: texts.map(line),
  wholeScreen,
});

beforeEach(() => {
  findText.mockReset().mockResolvedValue({});
  reveal.mockReset();
  showSession.mockClear();
  for (const id of Object.keys(outputs)) delete outputs[id];
  resetSessionMemoryForTests();
  setClaudeApi({ findText } as Partial<ClaudeApi> as ClaudeApi);
  const project = { color: "#fff", createdAt: 0, updatedAt: 0, lastActiveWorkspaceId: null };
  useProjectStore.setState({
    activeProjectId: "blog",
    projects: [
      { ...project, id: "shop", displayName: "Shop", canonicalPath: "/shop" },
      { ...project, id: "blog", displayName: "Blog", canonicalPath: "/blog" },
    ],
  });
  const workspace = (id: string, projectId: string, leaf: string) => ({
    id,
    projectId,
    name: `${id} area`,
    rootJson: JSON.stringify(
      createTerminalLeaf(leaf, { titleOverride: `${leaf} terminal` }),
    ),
    activePaneId: leaf,
    position: 0,
    createdAt: 0,
    updatedAt: 0,
    initialized: true,
  });
  useWorkspaceStore.setState({
    workspaces: [workspace("w1", "shop", "a"), workspace("w2", "blog", "b")],
  });
  const registry = getDefaultTerminalRuntimeRegistry((id) => ({
    open: () => undefined,
    write: () => undefined,
    focus: () => undefined,
    fit: () => undefined,
    dispose: () => undefined,
    findText: () => outputs[id] ?? output([]),
    reveal,
  }));
  registry.acquire("a");
  registry.acquire("b");
});
afterEach(() => {
  cleanup();
  resetDefaultTerminalRuntimeRegistryForTests();
  resetClaudeResumeForTests();
  vi.restoreAllMocks();
});

const onOpenChange = vi.fn();
const search = (text: string) => {
  render(<TerminalsSearchDialog open onOpenChange={onOpenChange} />);
  const input = screen.getByRole("combobox");
  fireEvent.change(input, { target: { value: text } });
  return input;
};
const texts = () =>
  screen.queryAllByRole("option").map((option) => option.textContent);

it("lists what every terminal has, the open project first", async () => {
  outputs.a = output(["old refund"]);
  outputs.b = output(["Refund two", "refund one"]);
  search(" refund ");
  await waitFor(() =>
    expect(texts()).toEqual(["Refund two", "refund one", "old refund"]),
  );
  expect(
    screen.getAllByRole("group").map((group) => group.getAttribute("aria-label")),
  ).toEqual(["b terminal, Blog › w2 area", "a terminal, Shop › w1 area"]);
  expect(screen.getAllByText("Refund")[0]!.tagName).toBe("MARK");
  // No terminal has a conversation.
  expect(findText).not.toHaveBeenCalled();
});

it("goes to the chosen place with the keyboard", async () => {
  outputs.a = output(["old refund"]);
  outputs.b = output(["refund two"]);
  const input = search("refund");
  fireEvent.keyDown(input, { key: "Enter" });
  expect(showSession).not.toHaveBeenCalled();
  await waitFor(() => expect(texts()).toHaveLength(2));
  fireEvent.keyDown(input, { key: "ArrowDown" });
  fireEvent.keyDown(input, { key: "ArrowDown" });
  expect(screen.getAllByRole("option")[1]).toHaveAttribute("aria-selected", "true");
  fireEvent.keyDown(input, { key: "Enter" });
  expect(onOpenChange).toHaveBeenLastCalledWith(false);
  await waitFor(() => expect(reveal).toHaveBeenCalledWith(line("old refund")));
  expect(showSession).toHaveBeenCalledWith("a");
});

it("searches conversations, which a whole screen does not keep", async () => {
  const hint = vi.spyOn(toast, "info");
  outputs.a = output(["refund on screen"], true);
  useSessionMemory.setState({ entries: { a: { claude: CLAUDE } } });
  findText.mockResolvedValue({
    [CLAUDE]: {
      count: 9,
      quotes: [
        { text: "the refund works", fromUser: false, at: 2 },
        { text: "fix the refund", fromUser: true, at: 1 },
      ],
    },
  });
  search("refund");
  await waitFor(() =>
    expect(texts()).toEqual([
      expect.stringContaining("the refund works"),
      expect.stringContaining("fix the refund"),
    ]),
  );
  expect(findText).toHaveBeenCalledWith(expect.any(Number), [CLAUDE], "refund");
  expect(screen.getByText(/^9 /)).toBeInTheDocument();
  fireEvent.click(screen.getAllByRole("option")[1]!);
  await waitFor(() => expect(hint).toHaveBeenCalled());
  expect(showSession).toHaveBeenCalledWith("a");
  expect(reveal).not.toHaveBeenCalled();
});

it("prefers output that can be scrolled to over the conversation", async () => {
  outputs.a = output(["refund in the output"]);
  useSessionMemory.setState({ entries: { a: { claude: CLAUDE } } });
  findText.mockResolvedValue({
    [CLAUDE]: {
      count: 1,
      quotes: [{ text: "said refund", fromUser: true, at: null }],
    },
  });
  search("refund");
  await waitFor(() => expect(texts()).toEqual(["refund in the output"]));
});

it("still finds output when the conversations cannot be read", async () => {
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  outputs.a = output(["refund"]);
  useSessionMemory.setState({ entries: { b: { claude: CLAUDE } } });
  findText.mockRejectedValue(new Error("gone"));
  search("refund");
  await waitFor(() => expect(texts()).toEqual(["refund"]));
});

it("waits for more than one letter and says when there is nothing", async () => {
  const input = search("r");
  await new Promise((resolve) => setTimeout(resolve, 250));
  expect(screen.queryByText(/Not found/)).toBeNull();
  fireEvent.change(input, { target: { value: "refund" } });
  expect(await screen.findByText(/Not found/)).toBeInTheDocument();
});
