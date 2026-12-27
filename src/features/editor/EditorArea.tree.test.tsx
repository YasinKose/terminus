import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/components/ui/tooltip";
import { gitApi, useGitStore } from "@/features/git/gitStore";
import { useProjectStore } from "@/features/projects/projectStore";
import { useUiStore } from "@/features/ui/uiStore";
import type { EditorPlace } from "@/lib/tauri/editor";
import type { GitApi, GitLocateInput } from "@/lib/tauri/git";
import { tauriSettingsApi } from "@/lib/tauri/settings";
import * as detection from "@/platform/detection";
import { changedFile, fakeDisk } from "@/test/fakeDisk";
import { stubWorkspaceWidth } from "@/test/workspaceWidth";
import { stateOf } from "./documents";
import { closeChosenTab } from "./editorActions";
import { EditorArea } from "./EditorArea";
import { resetEditorForTests, useEditorStore } from "./editorStore";
import { focusEditor, isEditorMeant } from "./focusCode";
import { resetTreeForTests } from "./treeStore";

const shop: EditorPlace = { projectId: "p", root: "/shop" };
const fix: EditorPlace = { projectId: "p", root: "/w/shop-fix" };

const locate = vi.fn<GitApi["locate"]>();
let folders: Record<string, string[]>;
let resizeTo: (width: number) => void;
let saveSetting: ReturnType<typeof vi.spyOn>;

const store = () => useEditorStore.getState();
const region = () => screen.getByRole("region", { name: "Editor" });
const tree = () => screen.queryByRole("tree");
const item = (name: string) => screen.getByRole("treeitem", { name });
const code = () => document.querySelector<HTMLElement>(".cm-content");
/** The one in the row of tabs. */
const toggle = () =>
  screen.getAllByRole("button", { name: /^(Show|Hide) files$/ }).at(-1)!;
const tabs = () =>
  screen.queryAllByRole("tab").map((tab) => tab.textContent);
const settle = (ms = 0) =>
  act(() => new Promise((done) => setTimeout(done, ms)));
const focusIsIn = (element: Element | null) =>
  element?.contains(document.activeElement) ?? false;

const area = (sessionId: string | null) => (
  <TooltipProvider>
    <main id="workspace-main">
      <button type="button">elsewhere</button>
      <EditorArea projectId="p" sessionId={sessionId} />
    </main>
  </TooltipProvider>
);

async function open(path: string, place = shop) {
  await act(() => store().openFile(place, path));
}
async function show(sessionId: string | null = "main") {
  const view = render(area(sessionId));
  // Where the terminal works is asked first, and then what is there.
  await waitFor(() => expect(locate).toHaveBeenCalled());
  await settle();
  return { ...view, select: (id: string) => view.rerender(area(id)) };
}

beforeEach(() => {
  resetEditorForTests();
  resetTreeForTests();
  useGitStore.setState(useGitStore.getInitialState(), true);
  folders = {
    "/shop": ["src/", "a.ts", "b.ts"],
    "/shop/src": ["app.ts"],
    "/w/shop-fix": ["fix.md"],
  };
  const { status } = fakeDisk(folders);
  locate.mockReset().mockImplementation(async ({ sessionId }) => ({
    root: sessionId === "fixer" ? "/w/shop-fix" : "/shop",
    worktrees: [],
    work: null,
    isOfProject: false,
  }));
  const git = { status, locate };
  useGitStore.getState().setApi(git as Partial<GitApi> as GitApi);
  useUiStore.setState({ sidePanel: null, gitPanelOpen: false, previewed: null });
  useProjectStore.setState({
    projects: [
      {
        id: "p",
        canonicalPath: "/shop",
        displayName: "shop",
        color: "#000",
        lastActiveWorkspaceId: null,
        createdAt: 0,
        updatedAt: 0,
      },
    ],
    activeProjectId: "p",
  });
  resizeTo = stubWorkspaceWidth(1000);
  saveSetting = vi
    .spyOn(tauriSettingsApi, "saveSetting")
    .mockResolvedValue(undefined);
  store().setOpen(true);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  useProjectStore.setState({ projects: [], activeProjectId: null });
});

describe("without a file", () => {
  it("shows the tree and one line of help", async () => {
    await show();
    expect(tree()).toBeVisible();
    expect(screen.getByText(/Choose a file/)).toBeVisible();
    expect(region()).toHaveStyle({ width: "568px" });
  });

  it("shows the tree also when it is not wanted, or alone when there is no room", async () => {
    act(() => useEditorStore.setState({ wantsTree: false }));
    await show();
    expect(tree()).toBeVisible();
    resizeTo(464);
    expect(tree()).toBeVisible();
    expect(screen.queryByText(/Choose a file/)).toBeNull();
    // It can be closed all the same, but not the tree in it.
    expect(
      screen.getByRole("button", { name: "Close the editor" }),
    ).toBeVisible();
    expect(screen.queryByRole("button", { name: "Hide files" })).toBeNull();
    expect(saveSetting).not.toHaveBeenCalled();
  });

  it.each([
    ["beside the terminals", 1000],
    ["over the terminals", 464],
  ])("gives the keyboard to the tree when it is opened %s", async (_, width) => {
    resizeTo(width);
    focusEditor();
    await show();
    await waitFor(() => expect(item("src")).toHaveFocus());
  });

  it("gives it to the area until the tree is there", async () => {
    let answer = () => {};
    locate.mockReturnValueOnce(
      new Promise((resolve) => {
        answer = () =>
          resolve({ root: "/shop", worktrees: [], work: null, isOfProject: false });
      }),
    );
    focusEditor();
    render(area("main"));
    await settle();
    expect(region()).toHaveFocus();
    expect(tree()).toBeNull();
    act(answer);
    await waitFor(() => expect(item("src")).toHaveFocus());
  });

  it("does not take it from who has it when the tree comes late", async () => {
    focusEditor();
    render(area("main"));
    act(() => screen.getByRole("button", { name: "elsewhere" }).focus());
    await waitFor(() => expect(tree()).not.toBeNull());
    await settle();
    expect(screen.getByRole("button", { name: "elsewhere" })).toHaveFocus();
  });
});

describe("the tree beside the code", () => {
  it("is as wide as it needs, and leaves the code its least width", async () => {
    await open("a.ts");
    await show();
    expect(tree()).toBeVisible();
    expect(region()).toHaveStyle({ width: "568px" });
    expect(screen.getByRole("separator")).toHaveAttribute(
      "aria-valuemin",
      "568",
    );
    // In the window that Terminus opens with.
    resizeTo(892);
    expect(tree()).toBeVisible();
    resizeTo(880);
    expect(tree()).toBeNull();
    expect(store().wantsTree).toBe(true);
  });

  it("goes and comes with its button, and that is saved", async () => {
    await open("a.ts");
    await show();
    act(() => code()!.focus());
    const hide = screen.getAllByRole("button", { name: "Hide files" }).at(-1)!;
    expect(hide).toHaveAttribute("aria-pressed", "true");
    await userEvent.click(hide);
    expect(tree()).toBeNull();
    expect(code()).toHaveFocus();
    expect(region()).toHaveStyle({ width: "500px" });
    expect(saveSetting).toHaveBeenLastCalledWith("editor.tree", false);

    await userEvent.click(screen.getByRole("button", { name: "Show files" }));
    expect(saveSetting).toHaveBeenLastCalledWith("editor.tree", true);
    await waitFor(() => expect(focusIsIn(tree())).toBe(true));
  });

  it("names the folder, and can be hidden there", async () => {
    await open("a.ts");
    await show();
    const heading = screen.getByRole("heading", { name: "shop" });
    expect(heading).toHaveAttribute("title", "/shop");
    act(() => item("a.ts").focus());
    const [hide] = screen.getAllByRole("button", { name: "Hide files" });
    expect(heading.parentElement).toContainElement(hide!);
    act(() => hide!.focus());
    await userEvent.keyboard("{Enter}");
    expect(tree()).toBeNull();
    // Nobody would have it otherwise, and Command+W would mean a terminal.
    await waitFor(() => expect(code()).toHaveFocus());
  });

  it("gives the keyboard to the code when it folds away", async () => {
    await open("a.ts");
    await show();
    act(() => item("a.ts").focus());
    resizeTo(800);
    await settle();
    expect(code()).toHaveFocus();
    expect(isEditorMeant()).toBe(true);
  });

  it("gives it to the code also when a click took it before", async () => {
    await open("a.ts");
    await show();
    act(() => item("a.ts").focus());
    // As a click on the button of the Git panel does it in WebKit.
    act(() => item("a.ts").blur());
    resizeTo(800);
    await settle();
    expect(tree()).toBeNull();
    expect(code()).toHaveFocus();
    expect(isEditorMeant()).toBe(true);
  });

  it("keeps the keyboard for a click, also on the first file", async () => {
    await show();
    await userEvent.click(item("a.ts"));
    await waitFor(() => expect(code()).not.toBeNull());
    await settle();
    expect(item("a.ts")).toHaveFocus();
    await userEvent.click(item("b.ts"));
    await settle();
    expect(tabs()).toEqual(["a.ts", "b.ts"]);
    expect(item("b.ts")).toHaveFocus();
    await userEvent.keyboard("{Enter}");
    await waitFor(() => expect(code()).toHaveFocus());
    expect(code()).toHaveTextContent("text of b.ts");
  });

  it("types nothing into the code with the Enter that opened it", async () => {
    await open("a.ts");
    await show();
    act(() => item("a.ts").focus());
    await userEvent.keyboard("{Enter>}");
    expect(code()).toHaveFocus();
    const enter = { key: "Enter", code: "Enter" };
    const lines = () => stateOf(store().tabs[0]!.id)?.doc.lines;
    fireEvent.keyDown(code()!, { ...enter, repeat: true });
    expect(lines()).toBe(2);
    await userEvent.keyboard("{/Enter}");
    fireEvent.keyDown(code()!, enter);
    expect(lines()).toBe(3);
  });

  it("gets the keyboard after the last file was closed", async () => {
    await open("a.ts");
    await open("b.ts");
    await show();
    act(() => code()!.focus());
    act(closeChosenTab);
    expect(focusIsIn(tree())).toBe(false);
    act(closeChosenTab);
    expect(tabs()).toEqual([]);
    await waitFor(() => expect(focusIsIn(tree())).toBe(true));
    expect(store().isOpen).toBe(true);
    expect(isEditorMeant()).toBe(true);
    act(closeChosenTab);
    expect(store().isOpen).toBe(false);
  });

  it("gets it also where it was folded away", async () => {
    resizeTo(464);
    await open("a.ts");
    await show();
    expect(tree()).toBeNull();
    act(() => screen.getByRole("tab").focus());
    await userEvent.keyboard("{Delete}");
    await waitFor(() => expect(focusIsIn(tree())).toBe(true));
  });
});

describe("the tree over the code", () => {
  const showOver = async (width = 464) => {
    resizeTo(width);
    await open("a.ts");
    await show();
    act(() => code()!.focus());
    expect(tree()).toBeNull();
    await userEvent.click(toggle());
    await waitFor(() => expect(focusIsIn(tree())).toBe(true));
  };
  const isOver = () => tree() !== null;

  it.each([
    ["the area covers the terminals", 464],
    ["the area stands beside them", 800],
  ])("opens with the same button when %s, and changes no wish", async (_, width) => {
    await showOver(width);
    expect(toggle()).toHaveAccessibleName("Hide files");
    expect(tabs()).toEqual(["a.ts"]);
    expect(code()).toBeInTheDocument();
    expect(store().wantsTree).toBe(true);
    expect(saveSetting).not.toHaveBeenCalled();
  });

  it("opens also when the tree is not wanted", async () => {
    act(() => useEditorStore.setState({ wantsTree: false }));
    await showOver();
    expect(store().wantsTree).toBe(false);
    expect(saveSetting).not.toHaveBeenCalled();
  });

  it.each([
    ["Escape", () => userEvent.keyboard("{Escape}")],
    ["the button", () => userEvent.click(toggle())],
    [
      "the button in it",
      () =>
        userEvent.click(screen.getAllByRole("button", { name: "Hide files" })[0]!),
    ],
    ["the chosen file", () => userEvent.click(item("a.ts"))],
  ])("goes away with %s, and the code has the keyboard", async (_, leave) => {
    await showOver();
    await leave();
    await settle();
    expect(isOver()).toBe(false);
    expect(code()).toHaveFocus();
    expect(store().wantsTree).toBe(true);
  });

  it("goes away with a file that is chosen by click or Enter", async () => {
    await showOver();
    await userEvent.click(item("b.ts"));
    expect(isOver()).toBe(false);
    await waitFor(() => expect(code()).toHaveFocus());
    expect(code()).toHaveTextContent("text of b.ts");
    await userEvent.click(toggle());
    await waitFor(() => expect(focusIsIn(tree())).toBe(true));
    // A folder is no file.
    await userEvent.click(item("src"));
    await settle();
    expect(isOver()).toBe(true);
    act(() => item("app.ts").focus());
    await userEvent.keyboard("{Enter}");
    await waitFor(() => expect(code()).toHaveFocus());
    expect(isOver()).toBe(false);
    expect(code()).toHaveTextContent("text of src/app.ts");
  });

  it("stays for a click on anything in it that is no file and no button", async () => {
    await showOver();
    await userEvent.click(item("src"));
    act(() => item("src").focus());
    for (const place of [screen.getByRole("heading"), tree()!]) {
      await userEvent.click(place);
      await settle(5);
      expect(isOver()).toBe(true);
      expect(item("src")).toHaveFocus();
    }
  });

  it("goes away with a click beside the code, which then has the keyboard", async () => {
    await showOver();
    // Nothing there takes the keyboard, so the area gets it.
    await userEvent.click(document.querySelector("footer")!);
    await settle(5);
    expect(isOver()).toBe(false);
    expect(code()).toHaveFocus();
  });

  it("goes away when the keyboard goes elsewhere, and leaves it there", async () => {
    await showOver();
    const elsewhere = screen.getByRole("button", { name: "elsewhere" });
    act(() => elsewhere.focus());
    await settle(5);
    expect(isOver()).toBe(false);
    expect(elsewhere).toHaveFocus();
  });

  it("means no terminal when nobody has the keyboard any more", async () => {
    await showOver();
    // As a click on a button of the title bar does it in WebKit.
    act(() => (document.activeElement as HTMLElement).blur());
    await settle(5);
    expect(isOver()).toBe(false);
    expect(code()).toHaveFocus();
  });

  it("stays while only another window has the focus", async () => {
    await showOver();
    // The browser tells it so, but the row still is the active element.
    fireEvent.blur(document.activeElement!);
    await settle(5);
    expect(isOver()).toBe(true);
  });

  it("does not come back by itself when there is room, and less again", async () => {
    await showOver();
    resizeTo(1000);
    expect(tree()).toBeVisible();
    expect(focusIsIn(tree())).toBe(true);
    resizeTo(464);
    expect(isOver()).toBe(false);
  });
});

it("follows the disk while it is shown, and asks Git once at a time", async () => {
  const status = vi.mocked(gitApi().status);
  const answer = await status("/shop");
  status.mockClear();
  let answerNow = () => {};
  status.mockReturnValueOnce(
    new Promise((resolve) => (answerNow = () => resolve(answer))),
  );
  await show();
  expect(status).toHaveBeenCalledOnce();
  act(() => void window.dispatchEvent(new Event("focus")));
  await settle();
  expect(status).toHaveBeenCalledOnce();

  folders["/shop"] = ["new.ts"];
  answerNow();
  await waitFor(() => expect(item("new.ts")).toBeVisible());
  expect(status).toHaveBeenCalledTimes(2);
});

describe("another worktree", () => {
  it("changes the tree and keeps the tabs, which then say where they are", async () => {
    await open("a.ts");
    const { select } = await show();
    expect(tabs()).toEqual(["a.ts"]);
    select("fixer");
    await screen.findByRole("heading", { name: "shop-fix" });
    expect(await screen.findByRole("treeitem", { name: "fix.md" })).toBeVisible();
    expect(screen.getAllByRole("treeitem")).toHaveLength(1);
    expect(code()).toHaveTextContent("text of a.ts");
    const tab = screen.getByRole("tab", { name: /^a\.ts, ?shop$/ });
    expect(tab).toHaveAttribute("title", "/shop/a.ts");

    await userEvent.click(item("fix.md"));
    expect(store().tabs.at(-1)).toMatchObject({ ...fix, path: "fix.md" });
    expect(screen.getByRole("tab", { name: "fix.md" })).toBeInTheDocument();
    select("main");
    await screen.findByRole("heading", { name: "shop" });
    expect(screen.getByRole("tab", { name: "a.ts" })).toBeInTheDocument();
    expect(
      screen.getByRole("tab", { name: /^fix\.md, ?shop-fix$/ }),
    ).toBeInTheDocument();
  });

  it("is no other one when only its name is written in another way", async () => {
    vi.spyOn(detection, "detectDesktopPlatform").mockReturnValue("macos");
    const root = "/dükkân".normalize("NFC");
    const { status } = fakeDisk({ [root]: ["a.ts"] });
    const git = {
      status,
      locate: async () => ({ ...(await locate({} as GitLocateInput)), root }),
    };
    useGitStore.getState().setApi(git as Partial<GitApi> as GitApi);
    await open("a.ts", { projectId: "p", root: root.normalize("NFD") });
    await show();
    expect(tabs()).toEqual(["a.ts"]);
    expect(item("a.ts")).toHaveAttribute("aria-selected", "true");
  });

  it("is the one of the Git panel while that is open", async () => {
    await show();
    act(() => {
      useGitStore.setState({
        target: { projectId: "p", sessionId: "main" },
        root: "/w/shop-fix",
      });
      useUiStore.getState().setSidePanel("git");
    });
    expect(screen.getByRole("heading", { name: "shop-fix" })).toBeVisible();
  });

  it("leaves `seen` of the Git panel alone", async () => {
    const { seen } = useGitStore.getState();
    useGitStore.getState().setApi({
      locate,
      status: async () => ({
        ...useGitStore.getState().status,
        isRepo: true,
        commitKey: "new",
        files: [changedFile("a.ts")],
      }),
    } as Partial<GitApi> as GitApi);
    const { select } = await show();
    expect(await screen.findByTitle("Modified")).toBeVisible();
    select("fixer");
    await screen.findByRole("heading", { name: "shop-fix" });
    expect(useGitStore.getState().seen).toBe(seen);
    expect(useGitStore.getState().root).toBeNull();
  });
});

it("is off with its area while the project closes", async () => {
  await show();
  act(() =>
    useEditorStore.setState({ closing: [{ projectId: "p", givenUp: [] }] }),
  );
  expect(tree()!.closest("[inert]")).toBe(region());
});
