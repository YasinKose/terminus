import { act, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useGitStore } from "@/features/git/gitStore";
import { useProjectStore } from "@/features/projects/projectStore";
import type { EditorApi, EditorPlace } from "@/lib/tauri/editor";
import type { GitFileEntry } from "@/lib/tauri/git";
import * as detection from "@/platform/detection";
import { changedFile, fakeDisk, type FakeEntry } from "@/test/fakeDisk";
import { stubEditorApi, writeMine } from "@/test/unsavedFiles";
import { resetEditorForTests, useEditorStore } from "./editorStore";
import { FileTree } from "./FileTree";
import { noteShownFile } from "./focusCode";
import { resetTreeForTests, useTreeStore } from "./treeStore";

const shop: EditorPlace = { projectId: "p", root: "/shop" };
const fix: EditorPlace = { projectId: "p", root: "/shop-fix" };

let folders: Record<string, FakeEntry[]>;
let changed: Record<string, GitFileEntry[]>;
let disk: ReturnType<typeof fakeDisk>;

const editor = () => useEditorStore.getState();
const tree = () => screen.getByRole("tree");
const item = (name: string | RegExp) => screen.getByRole("treeitem", { name });
const names = () =>
  screen.queryAllByRole("treeitem").map((row) => row.textContent);
const keys = (text: string) => userEvent.keyboard(text);
const renew = (place = shop) =>
  act(() => useTreeStore.getState().renew(place));
const settle = () => act(() => new Promise((done) => setTimeout(done)));

const area = (place: EditorPlace) => (
  <>
    <section data-editor aria-label="Editor" tabIndex={-1}>
      <FileTree place={place} />
    </section>
    <button type="button">elsewhere</button>
  </>
);

async function show(place = shop) {
  const view = render(area(place));
  await settle();
  return {
    ...view,
    move: async (next: EditorPlace) => {
      view.rerender(area(next));
      await settle();
    },
  };
}

beforeEach(() => {
  resetEditorForTests();
  resetTreeForTests();
  useGitStore.setState(useGitStore.getInitialState(), true);
  useProjectStore.setState({ activeProjectId: "p" });
  folders = {
    "/shop": ["src/", "test/", "a.ts", "b.ts"],
    "/shop/src": ["ui/", "app.ts"],
    "/shop/src/ui": ["Row.tsx"],
    "/shop/test": ["app.test.ts"],
    "/shop-fix": ["src/", "fix.md"],
    "/shop-fix/src": ["app.ts"],
  };
  changed = {};
  disk = fakeDisk(folders, changed);
});

afterEach(() => void vi.restoreAllMocks());

describe("rows", () => {
  it("are a tree, and folders are read when they are opened", async () => {
    await show();
    expect(tree()).toHaveAccessibleName("Files in shop");
    expect(names()).toEqual(["src", "test", "a.ts", "b.ts"]);
    expect(disk.list).toHaveBeenCalledExactlyOnceWith(shop, "");
    const src = item("src");
    expect(src).toHaveAttribute("aria-expanded", "false");
    expect(src).toHaveAttribute("aria-level", "1");
    expect(src).toHaveAttribute("aria-posinset", "1");
    expect(src).toHaveAttribute("aria-setsize", "4");
    expect(item("a.ts")).not.toHaveAttribute("aria-expanded");

    await userEvent.click(src);
    expect(disk.list).toHaveBeenLastCalledWith(shop, "src");
    expect(disk.list).toHaveBeenCalledTimes(2);
    expect(src).toHaveAttribute("aria-expanded", "true");
    expect(names()).toEqual(["src", "ui", "app.ts", "test", "a.ts", "b.ts"]);
    expect(item("app.ts")).toHaveAttribute("aria-level", "2");
    await userEvent.click(src);
    expect(names()).toEqual(["src", "test", "a.ts", "b.ts"]);
  });

  it("open once for two clicks at the same place", async () => {
    await show();
    await userEvent.dblClick(item("src"));
    expect(item("src")).toHaveAttribute("aria-expanded", "true");
  });

  it("dim what Git ignores", async () => {
    folders["/shop"] = ["src/", { name: "dist", isFolder: true, isIgnored: true }];
    await show();
    expect(item("dist")).toHaveClass("text-muted-foreground/70");
    expect(item("src")).not.toHaveClass("text-muted-foreground/70");
  });

  it("say why something cannot be opened, and do not open it", async () => {
    folders["/shop"] = [
      { name: "out", isFolder: true, opens: false },
      { name: "secret", opens: false },
    ];
    await show();
    for (const name of ["out", "secret"]) {
      const row = item(name);
      expect(row).toHaveAttribute("title", expect.stringMatching(/cannot be opened/));
      expect(row).toHaveAccessibleDescription(/cannot be opened/);
      expect(row).toHaveAttribute("aria-disabled", "true");
      expect(row).not.toHaveAttribute("aria-expanded");
      await userEvent.click(row);
      await keys("{Enter}{ArrowRight}");
    }
    expect(editor().tabs).toEqual([]);
    expect(disk.list).toHaveBeenCalledOnce();
  });

  it("are all drawn, and say that a folder has more than it shows", async () => {
    await show();
    const test = item("test");
    const shown = tree();
    // More than the 500 of the Git panel. Drawing the 2,000 that a folder can
    // have takes too long here: the test of `rowsOf` has them.
    const plain = { isFolder: false, isIgnored: false, opens: true };
    const entries = Array.from({ length: 600 }, (_, n) => ({
      ...plain,
      name: `f${n}`,
    }));
    disk.list.mockResolvedValueOnce({ entries, isCut: true });
    fireEvent.click(test);
    await settle();
    // Neither by role nor by text: that would look at every row.
    expect(shown.querySelectorAll("[role=treeitem]")).toHaveLength(604);
    expect(test).toHaveAccessibleDescription(/first 2,000/);
    const note = document.getElementById(test.getAttribute("aria-describedby")!);
    expect(note).toBeVisible();
    expect(note?.previousElementSibling).toHaveTextContent("f599");
  });

  it("say why a folder cannot be read, in its place", async () => {
    await show();
    disk.list.mockImplementation(async (_, path) => {
      if (path === "src") throw new Error("Permission denied");
      return { entries: [{ name: "src", isFolder: true, isIgnored: false, opens: true }], isCut: false };
    });
    await userEvent.click(item("src"));
    expect(await screen.findByText("Permission denied")).toBeVisible();
    expect(item("src")).toHaveAccessibleDescription("Permission denied");
  });

  it("have the letter and colour of the Git panel, and a dot above them", async () => {
    changed["/shop"] = [
      changedFile("a.ts"),
      changedFile("src/ui/Row.tsx", "untracked"),
    ];
    await show();
    const row = item("a.ts Modified");
    expect(row).toHaveTextContent("M");
    expect(screen.getByTitle("Modified")).toHaveClass("[--tone:var(--status-warning)]");
    expect(item("b.ts")).toHaveTextContent(/^b\.ts$/);
    const src = item("src Has changes");
    await userEvent.click(src);
    await userEvent.click(item("ui Has changes"));
    expect(item("Row.tsx Untracked")).toHaveTextContent("U");
    expect(item("test")).toBeInTheDocument();
  });

  // Finder writes an accent as a letter of its own, and Git does not.
  it.each([
    ["know their mark and tab on macOS", "macos", ["true"], /M$/],
    // There, both can be in the same folder.
    ["have nothing of the other file on Linux", "linux", ["false"], /md$/],
  ] as const)(
    "%s when Git writes the name in another way",
    async (_, platform, isChosen, text) => {
      vi.spyOn(detection, "detectDesktopPlatform").mockReturnValue(platform);
      folders["/shop"] = ["özet.md".normalize("NFD")];
      changed["/shop"] = [changedFile("özet.md".normalize("NFC"))];
      await show();
      await act(() => editor().openFile(shop, "özet.md".normalize("NFC")));
      const rows = screen.getAllByRole("treeitem");
      expect(rows.map((row) => row.ariaSelected)).toEqual(isChosen);
      expect(rows[0]).toHaveTextContent(text);

      await userEvent.click(rows[0]!);
      expect(editor().tabs).toHaveLength(platform === "macos" ? 1 : 2);
      expect(rows[0]).toHaveAttribute("aria-selected", "true");
    },
  );

  it("show any name as plain text", async () => {
    const evil = "<img src=x>\n\u202Egpj.exe";
    folders["/shop"] = [evil, "שלום.md", " a b "];
    await show();
    const rows = screen.getAllByRole("treeitem");
    expect(rows.map((row) => row.textContent)).toEqual([evil, "שלום.md", " a b "]);
    // Letters from right to left keep to themselves.
    for (const row of rows) expect(row.querySelector("bdi")).not.toBeNull();
    await userEvent.click(rows[0]!);
    expect(editor().tabs[0]?.path).toBe(evil);
    await userEvent.click(rows[2]!);
    expect(editor().tabs[1]?.path).toBe(" a b ");
  });

  it("mark the chosen file of this worktree", async () => {
    await show();
    await act(() => editor().openFile(shop, "a.ts"));
    expect(item("a.ts")).toHaveAttribute("aria-selected", "true");
    expect(item("b.ts")).toHaveAttribute("aria-selected", "false");
    await act(() => editor().openFile(shop, "src/app.ts"));
    // The tree does not go there.
    expect(names()).toHaveLength(4);
    await userEvent.click(item("src"));
    expect(item("app.ts")).toHaveAttribute("aria-selected", "true");
    await act(() => editor().openFile(fix, "a.ts"));
    expect(item("a.ts")).toHaveAttribute("aria-selected", "false");
    expect(item("app.ts")).toHaveAttribute("aria-selected", "false");
  });

  it("stay the same elements, and are laid out only in sight", async () => {
    await show();
    const row = item("a.ts");
    expect(row).toHaveClass("h-6", "[content-visibility:auto]");
    folders["/shop"] = ["new/", "a.ts"];
    await renew();
    expect(item("a.ts")).toBe(row);
  });
});

describe("the keyboard", () => {
  const enter = async () => {
    await show();
    act(() => item("src").focus());
  };

  it("has one stop in the tree", async () => {
    await show();
    const stops = () =>
      screen
        .getAllByRole("treeitem")
        .filter((row) => row.tabIndex === 0)
        .map((row) => row.textContent);
    expect(stops()).toEqual(["src"]);
    await userEvent.tab();
    expect(item("src")).toHaveFocus();
    await keys("{ArrowDown}");
    expect(stops()).toEqual(["test"]);
  });

  it("moves with the arrows, Home, and End", async () => {
    await enter();
    for (const [key, name] of [
      ["ArrowUp", "src"],
      ["ArrowDown", "test"],
      ["End", "b.ts"],
      ["ArrowDown", "b.ts"],
      ["ArrowRight", "b.ts"],
      ["ArrowLeft", "b.ts"],
      ["ArrowUp", "a.ts"],
      ["Home", "src"],
      ["ArrowLeft", "src"],
      // Opens it, then goes in.
      ["ArrowRight", "src"],
      ["ArrowRight", "ui"],
      ["ArrowDown", "app.ts"],
      // Out of it, then closes it.
      ["ArrowLeft", "src"],
      ["ArrowLeft", "src"],
      ["ArrowDown", "test"],
    ] as const) {
      await keys(`{${key}}`);
      expect([key, document.activeElement?.textContent]).toEqual([key, name]);
    }
    expect(names()).toEqual(["src", "test", "a.ts", "b.ts"]);
  });

  it("opens and closes a folder with Enter, once for each press", async () => {
    await enter();
    await keys("{Enter}");
    expect(item("src")).toHaveAttribute("aria-expanded", "true");
    fireEvent.keyDown(item("src"), { key: "Enter", repeat: true });
    expect(item("src")).toHaveAttribute("aria-expanded", "true");
    await keys("{Enter}");
    expect(item("src")).toHaveAttribute("aria-expanded", "false");
    expect(item("src")).toHaveFocus();
  });

  it("jumps to names by their letters", async () => {
    folders["/shop"] = ["app/", "assets/", "index.html", "my file.md", "my.md"];
    await show();
    act(() => item("app").focus());
    await keys("a");
    expect(item("assets")).toHaveFocus();
    act(() => vi.useFakeTimers({ toFake: ["Date"] }));
    vi.setSystemTime(Date.now() + 5000);
    fireEvent.keyDown(item("assets"), { key: "m" });
    expect(item("my file.md")).toHaveFocus();
    fireEvent.keyDown(document.activeElement!, { key: "y" });
    fireEvent.keyDown(document.activeElement!, { key: "." });
    expect(item("my.md")).toHaveFocus();
    // A word begins anew after a while.
    vi.setSystemTime(Date.now() + 5000);
    for (const key of ["M", "y", " ", "f"]) {
      fireEvent.keyDown(document.activeElement!, { key });
    }
    expect(item("my file.md")).toHaveFocus();
    vi.useRealTimers();
  });

  it("leaves keys with Command, Ctrl, or Alt to Terminus", async () => {
    await enter();
    for (const key of ["ArrowDown", "Enter", "t", "End"]) {
      for (const modifier of ["metaKey", "ctrlKey", "altKey"]) {
        const isLeft = fireEvent.keyDown(item("src"), { key, [modifier]: true });
        expect(isLeft).toBe(true);
      }
    }
    expect(item("src")).toHaveFocus();
    expect(item("src")).toHaveAttribute("aria-expanded", "false");
  });

  it("stays in the tree after a click on a file, and goes to it with Enter", async () => {
    await show();
    const focusCode = vi.fn();
    await userEvent.click(item("a.ts"));
    expect(editor().tabs).toMatchObject([{ root: "/shop", path: "a.ts" }]);
    const [tab] = editor().tabs;
    noteShownFile({ tabId: tab!.id, focus: focusCode });
    await settle();
    expect(item("a.ts")).toHaveFocus();
    // Also when it is the chosen one already.
    await userEvent.click(item("a.ts"));
    await settle();
    expect(item("a.ts")).toHaveFocus();
    expect(focusCode).not.toHaveBeenCalled();
    expect(editor().tabs).toHaveLength(1);
    await keys("{Enter}");
    expect(focusCode).toHaveBeenCalledOnce();
  });

  it("keeps the row, or gets the nearest one, when the folder is read again", async () => {
    await enter();
    await keys("{ArrowRight}{ArrowRight}{ArrowDown}");
    expect(item("app.ts")).toHaveFocus();
    folders["/shop/src"] = ["ui/", "abc.ts", "app.ts"];
    await renew();
    expect(item("app.ts")).toHaveFocus();
    expect(names()).toContain("abc.ts");
    folders["/shop/src"] = ["ui/", "abc.ts"];
    await renew();
    expect(item("abc.ts")).toHaveFocus();
    folders["/shop"] = ["test/"];
    delete folders["/shop/src"];
    await renew();
    expect(item("test")).toHaveFocus();
    folders["/shop"] = [];
    await renew();
    // Nobody would have it, and the next key would mean a terminal.
    expect(tree()).toHaveFocus();
    folders["/shop"] = ["a.ts"];
    await renew();
    expect(item("a.ts")).toHaveFocus();
  });

  it("is not taken from somewhere else when a row goes", async () => {
    await enter();
    const elsewhere = screen.getByRole("button", { name: "elsewhere" });
    act(() => elsewhere.focus());
    folders["/shop"] = ["test/"];
    await renew();
    expect(elsewhere).toHaveFocus();
  });

  it("is not taken when something else had it last, and is gone as well", async () => {
    await enter();
    const field = document.createElement("input");
    document.body.append(field);
    act(() => field.focus());
    field.remove();
    folders["/shop"] = ["test/"];
    await renew();
    // Whoever took the field away gives it on.
    expect(document.body).toHaveFocus();
  });

  it("stays in the tree when that shows another worktree", async () => {
    const { move } = await show();
    act(() => item("b.ts").focus());
    await move(fix);
    expect(names()).toEqual(["src", "fix.md"]);
    expect(tree()).toContainElement(document.activeElement as HTMLElement);
    expect(document.activeElement).toHaveAttribute("role", "treeitem");
  });

  it("goes to the area when the tree goes", async () => {
    const { rerender } = await show();
    act(() => item("b.ts").focus());
    rerender(<section data-editor aria-label="Editor" tabIndex={-1} />);
    await settle();
    expect(screen.getByRole("region", { name: "Editor" })).toHaveFocus();
  });
});

describe("the look at the disk", () => {
  it("comes again after a save", async () => {
    folders["/shop"] = ["new.ts"];
    await show();
    await act(() => editor().openFile(shop, "new.ts"));
    const [tab] = editor().tabs;
    act(() => writeMine(tab!.id));
    changed["/shop"] = [changedFile("new.ts")];
    disk.status.mockClear();
    const write: EditorApi["write"] = async () => ({
      kind: "saved",
      version: "v2",
      stamp: "s2",
    });
    stubEditorApi({ list: disk.list, write });
    await act(async () => void (await editor().save(tab!.id)));
    await settle();
    expect(disk.status).toHaveBeenCalledOnce();
    expect(item("new.ts Modified")).toBeInTheDocument();
  });

  it("does not come while the project closes", async () => {
    await show();
    disk.list.mockClear();
    const closing = [{ projectId: "p", givenUp: [] }];
    act(() => useEditorStore.setState({ closing }));
    await userEvent.click(item("src"));
    expect(disk.list).not.toHaveBeenCalled();
    expect(names()).toHaveLength(4);
  });

  it("leaves what the user reads where it is", async () => {
    folders["/shop"] = Array.from({ length: 100 }, (_, n) => `f${n}`);
    await show();
    tree().scrollTop = 480;
    folders["/shop"] = ["a/", "b/", ...folders["/shop"]!];
    await renew();
    expect(tree().scrollTop).toBe(528);
    // At the top, what is new there is to be seen.
    tree().scrollTop = 0;
    folders["/shop"] = ["0/", ...folders["/shop"]!];
    await renew();
    expect(tree().scrollTop).toBe(0);
  });

  it("shows each worktree with what was opened there", async () => {
    const { move } = await show();
    await userEvent.click(item("src"));
    await move(fix);
    expect(names()).toEqual(["src", "fix.md"]);
    await move(shop);
    expect(names()).toEqual(["src", "ui", "app.ts", "test", "a.ts", "b.ts"]);
  });

  it("says that a worktree is gone", async () => {
    await show();
    disk.list.mockRejectedValue({ code: "FILE_DENIED", message: "x" });
    await renew();
    expect(names()).toEqual([]);
    expect(screen.getByText(/not there any more/)).toBeVisible();
  });
});
