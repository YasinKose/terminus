import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { GitApi, GitWorktree } from "@/lib/tauri/git";
import { useUiStore } from "@/features/ui/uiStore";
import { GitPanel } from "./GitPanel";
import { useGitStore } from "./gitStore";

const trees: GitWorktree[] = [
  { root: "/w/shop", name: "shop", branch: "main", isMain: true },
  { root: "/w/trees/fix", name: "fix", branch: "fix/total", isMain: false },
];
let work: Record<string, string>;
let api: GitApi;

function panel(sessionId: string | null) {
  return (
    <TooltipProvider>
      <GitPanel
        projectId="p"
        sessionId={sessionId}
        open
        onClose={vi.fn()}
      />
    </TooltipProvider>
  );
}

const picker = (name: string) =>
  screen.findByRole("button", { name: `Worktree: ${name}` });

describe("GitPanel with worktrees", () => {
  beforeEach(() => {
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );
    Element.prototype.scrollIntoView = vi.fn();
    Element.prototype.hasPointerCapture = vi.fn(() => false);
    work = { main: "/w/shop", fixer: "/w/trees/fix" };
    api = {
      locate: vi.fn(async ({ sessionId, pinned }) => ({
        root: pinned ?? work[sessionId ?? ""] ?? null,
        worktrees: trees,
        work:
          trees.find(
            ({ root }) =>
              pinned && pinned !== root && work[sessionId ?? ""] === root,
          ) ?? null,
        isOfProject: false,
      })),
      status: vi.fn(async (root) => ({
        isRepo: true,
        commitKey: root,
        branch: trees.find((tree) => tree.root === root)?.branch ?? null,
        detachedAt: null,
        upstream: null,
        ahead: 0,
        behind: 0,
        files: [
          {
            path: `${root.split("/").pop()}.ts`,
            status: "modified",
            staged: true,
            unstaged: false,
            untracked: false,
          },
        ],
        hasConflicts: false,
      })),
      diffFile: vi.fn(),
      stage: vi.fn(),
      unstage: vi.fn(),
      commit: vi.fn(async () => "abc"),
      branches: vi.fn(async (root) =>
        trees.map((tree) => ({
          name: tree.branch ?? "",
          isCurrent: tree.root === root,
          isRemote: false,
          openIn: tree.root === root ? null : tree.root,
        })),
      ),
      checkout: vi.fn(),
      createBranch: vi.fn(),
      stashList: vi.fn(async () => []),
      stashPush: vi.fn(),
      stashPop: vi.fn(),
    };
    useGitStore.setState({ pins: {}, drafts: {}, busy: false });
    void useGitStore.getState().refresh(null);
    useGitStore.getState().setApi(api);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("goes with the selected terminal", async () => {
    const { rerender } = render(panel("main"));
    expect(await picker("shop")).toHaveTextContent("Follows the terminal");
    expect(screen.getByTitle("shop.ts")).toBeVisible();

    rerender(panel("fixer"));
    expect(await picker("fix")).toBeVisible();
    expect(screen.getByTitle("fix.ts")).toBeVisible();
    expect(screen.queryByTitle("shop.ts")).not.toBeInTheDocument();
  });

  it("shows a file as Git names it, also with a backslash in the name", async () => {
    const file = {
      status: "modified",
      staged: false,
      unstaged: true,
      untracked: false,
    };
    const status = vi.mocked(api.status).getMockImplementation()!;
    vi.mocked(api.status).mockImplementation(async (root) => ({
      ...(await status(root)),
      files: [
        { ...file, path: "src\\config.ts" },
        { ...file, path: "src/config.ts" },
      ],
    }));
    render(panel("main"));
    const [apart, inside] = [
      await screen.findByTitle("src\\config.ts"),
      screen.getByTitle("src/config.ts"),
    ];
    expect(apart).toHaveTextContent(/^Msrc\\config\.ts$/);
    expect(inside).toHaveTextContent(/^Mconfig\.tssrc$/);
  });

  it("says while a branch is being named, not for a commit message", async () => {
    const holdsWork = () => useUiStore.getState().panelHoldsWork;
    const user = userEvent.setup();
    const { unmount } = render(panel("main"));
    await picker("shop");
    // Kept for the next time that the panel is opened.
    await user.type(screen.getByLabelText("Commit message"), "fix: total");
    expect(holdsWork()).toBe(false);
    await user.click(screen.getByRole("button", { name: "Create branch" }));
    const name = screen.getByLabelText("New branch name");
    await user.type(name, "f");
    expect(holdsWork()).toBe(true);
    await user.clear(name);
    expect(holdsWork()).toBe(false);
    await user.type(name, "f");
    unmount();
    expect(holdsWork()).toBe(false);
  });

  it("can be told to stay at one worktree and to follow again", async () => {
    const user = userEvent.setup();
    const { rerender } = render(panel("main"));
    await user.click(await picker("shop"));
    await user.click(await screen.findByRole("menuitemradio", { name: /^fix/ }));
    expect(await picker("fix")).toHaveTextContent("Pinned");
    expect(screen.getByRole("status")).toHaveTextContent("works in shop");
    await user.click(screen.getByRole("button", { name: "Show" }));
    expect(await picker("shop")).toHaveTextContent("Follows the terminal");
    await user.click(await picker("shop"));
    await user.click(await screen.findByRole("menuitemradio", { name: /^fix/ }));
    // Also when there is no other one any more.
    vi.mocked(api.locate).mockImplementation(async ({ pinned }) => ({
      root: pinned ?? "/w/shop",
      worktrees: pinned ? trees.slice(1) : trees,
      work: null,
      isOfProject: false,
    }));

    rerender(panel(null));
    rerender(panel("main"));
    await waitFor(() => expect(useGitStore.getState().loading).toBe(false));
    await user.click(await picker("fix"));
    await user.click(
      await screen.findByRole("menuitemradio", { name: /^Follow the/ }),
    );
    expect(await picker("shop")).toHaveTextContent("Follows the terminal");
  });

  it("leads away from a worktree that cannot be read", async () => {
    const user = userEvent.setup();
    const status = vi.mocked(api.status).getMockImplementation()!;
    vi.mocked(api.status).mockImplementation((root) =>
      root === "/w/shop" ? status(root) : Promise.reject(new Error("broken")),
    );
    render(panel("main"));
    await user.click(await picker("shop"));
    await user.click(await screen.findByRole("menuitemradio", { name: /^fix/ }));
    expect(await screen.findByText("broken")).toBeVisible();
    await user.click(await picker("fix"));
    await user.click(
      await screen.findByRole("menuitemradio", { name: /^Follow the/ }),
    );
    expect(await screen.findByTitle("shop.ts")).toBeVisible();
  });

  it("shows a branch where it is open instead of checking it out", async () => {
    const user = userEvent.setup();
    render(panel("main"));
    await picker("shop");
    await user.click(screen.getByRole("combobox", { name: "Switch branch" }));
    await user.click(await screen.findByRole("option", { name: /fix\/total/ }));

    expect(await picker("fix")).toBeVisible();
    expect(api.checkout).not.toHaveBeenCalled();
  });

  it("follows Claude into another worktree, but not while the user writes", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    render(panel("main"));
    await picker("shop");
    await user.type(screen.getByLabelText("Commit message"), "fix");
    act(() => (document.activeElement as HTMLElement).blur());
    work.main = "/w/trees/fix";
    await act(() => vi.advanceTimersByTimeAsync(6_000));
    expect(await picker("shop")).toBeVisible();
    expect(screen.getByRole("status")).toHaveTextContent(
      "The terminal now works in fix.",
    );
    await user.click(screen.getByRole("button", { name: "Show" }));
    expect(await picker("fix")).toBeVisible();
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
    work.main = "/w/shop";
    act(() => (document.activeElement as HTMLElement).blur());
    await act(() => vi.advanceTimersByTimeAsync(6_000));
    expect(await picker("shop")).toBeVisible();
    expect(screen.getByLabelText("Commit message")).toHaveValue("fix");
    work.main = "/w/trees/fix";

    await user.clear(screen.getByLabelText("Commit message"));
    act(() => (document.activeElement as HTMLElement).blur());
    await act(() => vi.advanceTimersByTimeAsync(6_000));
    expect(await picker("fix")).toBeVisible();
  });
});
