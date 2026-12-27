import { undo } from "@codemirror/commands";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  EditorApi,
  EditorPlace,
  TextFile,
  Written,
} from "@/lib/tauri/editor";
import { tauriSettingsApi } from "@/lib/tauri/settings";
import * as detection from "@/platform/detection";
import {
  outsideOf,
  replaceText,
  setState,
  stateOf,
} from "./documents";
import {
  hasUnsavedText,
  hidesTerminals,
  resetEditorForTests,
  revealTerminals,
  unsavedTabs,
  useEditorStore,
  type EditorTab,
} from "./editorStore";

const shop: EditorPlace = { projectId: "shop", root: "/shop" };
const blog: EditorPlace = { projectId: "blog", root: "/blog" };
/** Another project in the same folder. */
const shopAgain: EditorPlace = { projectId: "again", root: "/shop" };

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((onValue, onError) => {
    resolve = onValue;
    reject = onError;
  });
  return { promise, resolve, reject };
}

function fileOf(path: string, more: Partial<TextFile> = {}): TextFile {
  return {
    path,
    text: `text of ${path}\n`,
    version: "v1",
    stamp: "s1",
    lineEnding: "lf",
    hasBom: false,
    byteSize: 10,
    readOnly: null,
    ...more,
  };
}

const saved = (number: number): Written => ({
  kind: "saved",
  version: `v${number}`,
  stamp: `s${number}`,
});

const api = {
  list: vi.fn<EditorApi["list"]>(),
  read: vi.fn<EditorApi["read"]>(),
  write: vi.fn<EditorApi["write"]>(),
  look: vi.fn<EditorApi["look"]>(),
};
const saveSetting = vi.spyOn(tauriSettingsApi, "saveSetting");

const store = () => useEditorStore.getState();
const paths = () => store().tabs.map((tab) => tab.path);

function tabFor(path: string): EditorTab {
  const tab = store().tabs.find((tab) => tab.path === path);
  if (!tab) throw new Error(`no tab for ${path}`);
  return tab;
}

async function open(path: string, place = shop): Promise<string> {
  await store().openFile(place, path);
  return tabFor(path).id;
}

/** What the view does after every change of the user. */
function type(id: string, text: string): void {
  replaceText(id, text, true);
  const state = stateOf(id);
  if (state) store().noteEdit(id, setState(id, state));
}

const textIn = (id: string) => stateOf(id)?.doc.toString();

beforeEach(() => {
  resetEditorForTests();
  vi.resetAllMocks();
  api.read.mockImplementation(async (_, path) => fileOf(path));
  saveSetting.mockResolvedValue(undefined);
  store().setApi(api);
});

describe("opening files", () => {
  it("shows the text of a file with what Save expects", async () => {
    store().setOpen(false);
    useEditorStore.setState({ openedLast: "panel" });
    await store().openFile(shop, "a.ts", "modified");

    expect(api.read).toHaveBeenCalledExactlyOnceWith(shop, "a.ts");
    const tab = tabFor("a.ts");
    expect(tab).toStrictEqual({
      id: tab.id,
      projectId: "shop",
      root: "/shop",
      path: "a.ts",
      gitStatus: "modified",
      phase: "ready",
      problem: null,
      file: {
        path: "a.ts",
        lineEnding: "lf",
        hasBom: false,
        byteSize: 10,
        readOnly: null,
      },
      accepted: "v1",
      stamp: "s1",
      isDirty: false,
      isSaving: false,
      outside: null,
      difference: null,
    });
    expect(textIn(tab.id)).toBe("text of a.ts\n");
    expect(store()).toMatchObject({
      isOpen: true,
      openedLast: "editor",
      selected: { shop: tab.id },
    });
  });

  it("has one tab and one read for a file, also while it loads", async () => {
    const reading = deferred<TextFile>();
    api.read.mockReturnValueOnce(reading.promise);
    const first = store().openFile(shop, "a.ts", "modified");
    expect(tabFor("a.ts").phase).toBe("loading");
    const second = store().openFile(shop, "a.ts");
    reading.resolve(fileOf("a.ts"));
    await Promise.all([first, second]);

    const b = await open("b.ts");
    expect(store().selected).toEqual({ shop: b });
    store().setOpen(false);
    await store().openFile(shop, "a.ts");

    expect(paths()).toEqual(["a.ts", "b.ts"]);
    expect(api.read).toHaveBeenCalledTimes(2);
    expect(store().selected).toEqual({ shop: tabFor("a.ts").id });
    expect(store().isOpen).toBe(true);
  });

  it("notes a new Git status and keeps the known one without", async () => {
    await store().openFile(shop, "a.ts", "modified");
    await store().openFile(shop, "a.ts");
    expect(tabFor("a.ts").gitStatus).toBe("modified");
    await store().openFile(shop, "a.ts", null);
    expect(tabFor("a.ts").gitStatus).toBeNull();
  });

  it("tells the same path in another worktree or project apart", async () => {
    await store().openFile(shop, "a.ts");
    await store().openFile({ ...shop, root: "/shop-2" }, "a.ts");
    await store().openFile({ ...shop, projectId: "blog" }, "a.ts");
    expect(new Set(store().tabs.map((tab) => tab.id)).size).toBe(3);
    expect(api.read).toHaveBeenCalledTimes(3);
  });

  describe("whose name can be written in two ways", () => {
    // Finder takes an accent apart, Git puts it together.
    const apart = "şık/özet.md".normalize("NFD");
    const together = apart.normalize("NFC");
    const at = (root: string): EditorPlace => ({ projectId: "shop", root });
    const on = (platform: detection.DesktopPlatform) =>
      vi.spyOn(detection, "detectDesktopPlatform").mockReturnValue(platform);
    afterEach(() => vi.mocked(detection.detectDesktopPlatform).mockRestore());

    it("has one tab on macOS, with the path that came first", async () => {
      on("macos");
      const place = at("/işler".normalize("NFD"));
      const id = await open(apart, place);
      await store().openFile(at("/işler".normalize("NFC")), together, "added");
      expect(store().tabs).toMatchObject([
        { id, root: place.root, path: apart, gitStatus: "added" },
      ]);
      expect(api.read).toHaveBeenCalledExactlyOnceWith(place, apart);
      await open("other.md");
      expect(store().tabs).toHaveLength(2);
    });

    it.each(["linux", "windows"] as const)(
      "is two files on %s",
      async (platform) => {
        on(platform);
        for (const path of [apart, together]) await open(path);
        expect(paths()).toEqual([apart, together]);
        expect(api.read).toHaveBeenCalledTimes(2);
      },
    );

    it.each([
      ["one after the other on macOS", "macos", 1],
      ["at the same time on linux", "linux", 2],
    ] as const)("is written %s", async (_, platform, count) => {
      on(platform);
      const ids = [await open(apart), await open(together, shopAgain)];
      const first = deferred<Written>();
      api.write.mockReturnValueOnce(first.promise);
      api.write.mockResolvedValue(saved(3));
      for (const id of ids) type(id, "mine");
      const savings = ids.map((id) => store().save(id));
      await vi.waitFor(() => expect(api.write).toHaveBeenCalled());
      await Promise.resolve();
      expect(api.write).toHaveBeenCalledTimes(count);
      first.resolve(saved(2));
      expect(await Promise.all(savings)).toEqual([true, true]);
      expect(api.write).toHaveBeenCalledTimes(2);
    });
  });

  it("reads a file again that could not be read", async () => {
    api.read.mockRejectedValueOnce({
      code: "FILE_OP_FAILED",
      message: "file not found: a.ts",
    });
    const id = await open("a.ts");
    expect(tabFor("a.ts")).toMatchObject({
      phase: "failed",
      problem: "file not found: a.ts",
      file: null,
    });
    expect(await store().save(id)).toBe(false);

    await store().openFile(shop, "a.ts");
    expect(tabFor("a.ts")).toMatchObject({ id, phase: "ready", problem: null });
    expect(textIn(id)).toBe("text of a.ts\n");
    expect(api.write).not.toHaveBeenCalled();
  });

  it.each([
    ["the tab", () => store().dropTab(tabFor("a.ts").id)],
    ["the project", () => store().dropProject("shop")],
  ])("does not come back when it answers after %s is gone", async (_, drop) => {
    const reading = deferred<TextFile>();
    api.read.mockReturnValueOnce(reading.promise);
    const opening = store().openFile(shop, "a.ts");
    const { id } = tabFor("a.ts");
    drop();
    reading.resolve(fileOf("a.ts"));
    await opening;

    expect(store().tabs).toEqual([]);
    expect(stateOf(id)).toBeUndefined();
  });

  it("ignores the late answer for a tab that was closed and opened again", async () => {
    const late = deferred<TextFile>();
    api.read.mockReturnValueOnce(late.promise);
    const first = store().openFile(shop, "a.ts");
    store().dropTab(tabFor("a.ts").id);
    const id = await open("a.ts");
    late.resolve(fileOf("a.ts", { text: "old", version: "v0" }));
    await first;

    expect(tabFor("a.ts")).toMatchObject({ id, accepted: "v1" });
    expect(textIn(id)).toBe("text of a.ts\n");
  });
});

describe("tabs", () => {
  it("selects the neighbour on the right, else on the left", async () => {
    const [a, b, c] = [await open("a"), await open("b"), await open("c")];
    const other = await open("x", blog);
    store().selectTab(b);
    store().dropTab(b);
    expect(store().selected).toEqual({ shop: c, blog: other });
    expect(stateOf(b)).toBeUndefined();
    store().dropTab(c);
    expect(store().selected).toEqual({ shop: a, blog: other });
    store().dropTab(a);
    expect(store().selected).toEqual({ shop: null, blog: other });
  });

  it("stays on the selected tab when another one goes", async () => {
    const [a, b] = [await open("a"), await open("b")];
    store().dropTab(a);
    expect(store().selected).toEqual({ shop: b });
    store().dropTab(a);
    store().selectTab(a);
    expect(store().selected).toEqual({ shop: b });
  });

  it("keeps the tabs of the other projects", async () => {
    const a = await open("a");
    const x = await open("x", blog);
    store().dropProject("shop");
    expect(paths()).toEqual(["x"]);
    expect(store().selected).toEqual({ blog: x });
    expect(stateOf(a)).toBeUndefined();
    expect(textIn(x)).toBe("text of x\n");
  });

  it("tells nobody about a key press that changes nothing here", async () => {
    const id = await open("a.ts");
    store().noteEdit(id, true);
    const before = store();
    store().noteEdit(id, true);
    expect(store()).toBe(before);
    store().noteEdit(id, false);
    expect(tabFor("a.ts").isDirty).toBe(false);
  });
});

describe("text that is not saved", () => {
  it("is known for all projects, or for one", async () => {
    const [a, , post] = [
      await open("a.ts"),
      await open("b.ts"),
      await open("post.md", blog),
    ];
    expect(unsavedTabs()).toEqual([]);
    type(a!, "x");
    type(post!, "y");
    expect(unsavedTabs()).toEqual([a, post]);
    expect(unsavedTabs("shop")).toEqual([a]);
    expect(unsavedTabs("other")).toEqual([]);
  });

  it("counts while it is written", async () => {
    const id = await open("a.ts");
    type(id, "x");
    const writing = deferred<Written>();
    api.write.mockReturnValue(writing.promise);
    const saving = store().save(id);
    expect(unsavedTabs()).toEqual([id]);
    writing.resolve(saved(2));
    await saving;
    expect(unsavedTabs()).toEqual([]);
  });

  it("is no question any more once its tab is gone", async () => {
    const [a, b] = [await open("a.ts"), await open("b.ts")];
    useEditorStore.setState({ closingTab: a });
    store().dropTab(b);
    store().dropProject("blog");
    expect(store().closingTab).toBe(a);
    store().dropTab(a);
    expect(store().closingTab).toBeNull();

    useEditorStore.setState({ closingTab: await open("c.ts") });
    store().dropProject("shop");
    expect(store().closingTab).toBeNull();
  });
});

describe("saving", () => {
  it("sends the accepted version, the line ending, and the mark", async () => {
    api.read.mockResolvedValueOnce(
      fileOf("a.ts", { lineEnding: "crLf", hasBom: true }),
    );
    const id = await open("a.ts");
    type(id, "one\ntwo");
    const writing = deferred<Written>();
    api.write.mockReturnValueOnce(writing.promise);
    const saving = store().save(id);
    expect(tabFor("a.ts")).toMatchObject({ isDirty: true, isSaving: true });
    writing.resolve(saved(2));

    expect(await saving).toBe(true);
    expect(api.write).toHaveBeenCalledExactlyOnceWith(shop, "a.ts", {
      text: "one\ntwo",
      lineEnding: "crLf",
      hasBom: true,
      version: "v1",
    });
    expect(tabFor("a.ts")).toMatchObject({
      accepted: "v2",
      stamp: "s2",
      isDirty: false,
      isSaving: false,
    });
  });

  it("keeps what was typed meanwhile as unsaved", async () => {
    const id = await open("a.ts");
    type(id, "one");
    const writing = deferred<Written>();
    api.write.mockReturnValueOnce(writing.promise);
    const saving = store().save(id);
    type(id, "one two");
    writing.resolve(saved(2));

    // A tab may be closed on `true`, and this text is nowhere else.
    expect(await saving).toBe(false);
    expect(textIn(id)).toBe("one two");
    expect(tabFor("a.ts")).toMatchObject({
      isDirty: true,
      accepted: "v2",
      problem: null,
      outside: null,
    });
  });

  it("counts as unsaved while it writes what the user has undone", async () => {
    const id = await open("a.ts");
    type(id, "one");
    const writing = deferred<Written>();
    api.write.mockReturnValueOnce(writing.promise);
    const saving = store().save(id);
    undo({
      state: stateOf(id)!,
      dispatch: ({ state }) => store().noteEdit(id, setState(id, state)),
    });
    expect(textIn(id)).toBe("text of a.ts\n");
    // Like the disk before the write, not like the one after it.
    expect(tabFor("a.ts").isDirty).toBe(false);
    expect(hasUnsavedText(tabFor("a.ts"))).toBe(true);

    writing.resolve(saved(2));
    expect(await saving).toBe(false);
    expect(tabFor("a.ts")).toMatchObject({ isDirty: true, isSaving: false });
    expect(hasUnsavedText(tabFor("a.ts"))).toBe(true);

    api.write.mockResolvedValueOnce(saved(3));
    expect(await store().save(id)).toBe(true);
    expect(hasUnsavedText(tabFor("a.ts"))).toBe(false);
  });

  it("asks the text itself whether there is something to save", async () => {
    const id = await open("a.ts");
    replaceText(id, "changed, and nobody noted it", true);
    api.write.mockRejectedValueOnce(new Error("no permission"));
    expect(await store().save(id)).toBe(false);
    expect(api.write).toHaveBeenCalledTimes(1);
    expect(tabFor("a.ts").isDirty).toBe(true);

    replaceText(id, "text of a.ts\n", true);
    expect(await store().save(id)).toBe(true);
    expect(api.write).toHaveBeenCalledTimes(1);
    expect(tabFor("a.ts").isDirty).toBe(false);
  });

  it("never writes a file twice at a time", async () => {
    const id = await open("a.ts");
    type(id, "one");
    const [first, second] = [deferred<Written>(), deferred<Written>()];
    api.write
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);
    const savings = [store().save(id)];
    type(id, "two");
    savings.push(store().save(id), store().save(id));
    await Promise.resolve();
    expect(api.write).toHaveBeenCalledTimes(1);

    first.resolve(saved(2));
    await savings[0];
    await vi.waitFor(() => expect(api.write).toHaveBeenCalledTimes(2));
    expect(api.write).toHaveBeenLastCalledWith(
      shop,
      "a.ts",
      expect.objectContaining({ text: "two", version: "v2" }),
    );
    second.resolve(saved(3));

    // More was typed during the first one; the third one has nothing to do.
    expect(await Promise.all(savings)).toEqual([false, true, true]);
    expect(api.write).toHaveBeenCalledTimes(2);
    expect(tabFor("a.ts")).toMatchObject({ isDirty: false, accepted: "v3" });
  });

  it("waits also for the save of a tab that was closed since", async () => {
    const id = await open("a.ts");
    type(id, "one");
    const writing = deferred<Written>();
    api.write.mockReturnValueOnce(writing.promise);
    const saving = store().save(id);
    store().dropTab(id);
    const again = await open("a.ts");
    type(again, "two");
    api.write.mockResolvedValueOnce(saved(3));
    const savingAgain = store().save(again);
    await Promise.resolve();
    expect(api.write).toHaveBeenCalledTimes(1);

    writing.resolve(saved(2));
    expect(await Promise.all([saving, savingAgain])).toEqual([true, true]);
    expect(stateOf(id)).toBeUndefined();
    expect(paths()).toEqual(["a.ts"]);
  });

  it("writes nothing when the text is on the disk already", async () => {
    const id = await open("a.ts");
    expect(await store().save(id)).toBe(true);
    expect(api.write).not.toHaveBeenCalled();
  });

  it("writes nothing for a tab that is read only or gone", async () => {
    api.read.mockResolvedValueOnce(
      fileOf("a.ts", { readOnly: "mixedLineEndings" }),
    );
    const id = await open("a.ts");
    store().noteEdit(id, true);
    expect(await store().save(id)).toBe(false);
    expect(await store().save("nothing")).toBe(false);
    expect(api.write).not.toHaveBeenCalled();
  });

  it("keeps the text and the other version when the file was changed", async () => {
    const id = await open("a.ts");
    type(id, "mine");
    const file = fileOf("a.ts", { text: "theirs", version: "v7", stamp: "s7" });
    api.write.mockResolvedValueOnce({ kind: "changed", file });

    expect(await store().save(id)).toBe(false);
    expect(tabFor("a.ts")).toMatchObject({
      outside: { kind: "changed", version: "v7" },
      difference: { version: "v7" },
      accepted: "v1",
      stamp: "s1",
      isDirty: true,
      isSaving: false,
    });
    expect(textIn(id)).toBe("mine");
    expect(outsideOf(id)).toBe(file);
  });

  it.each([
    ["is being changed just now", "v1", /being changed right now/],
    ["is too large to be read now", null, /cannot be shown/],
  ])("only says so when the file %s", async (_, version, problem) => {
    const id = await open("a.ts");
    type(id, "mine");
    api.write.mockResolvedValueOnce({
      kind: "changed",
      file: fileOf("a.ts", { version }),
    });

    expect(await store().save(id)).toBe(false);
    expect(tabFor("a.ts")).toMatchObject({
      outside: null,
      difference: null,
      problem: expect.stringMatching(problem),
      isDirty: true,
      isSaving: false,
    });
    expect(textIn(id)).toBe("mine");
    expect(outsideOf(id)).toBeNull();
  });

  it("keeps the text of a file that was deleted", async () => {
    const id = await open("a.ts");
    type(id, "mine");
    api.write.mockResolvedValueOnce({ kind: "deleted" });

    expect(await store().save(id)).toBe(false);
    expect(tabFor("a.ts")).toMatchObject({
      outside: { kind: "deleted" },
      difference: null,
      accepted: "v1",
      isDirty: true,
      isSaving: false,
    });
    expect(textIn(id)).toBe("mine");
  });

  it("says why nothing was saved until a save works", async () => {
    const id = await open("a.ts");
    type(id, "mine");
    api.write.mockRejectedValueOnce({
      code: "FILE_DENIED",
      message: "/shop is not a folder of this project",
    });

    expect(await store().save(id)).toBe(false);
    expect(tabFor("a.ts")).toMatchObject({
      problem: "/shop is not a folder of this project",
      phase: "ready",
      outside: null,
      isDirty: true,
      isSaving: false,
    });
    expect(textIn(id)).toBe("mine");

    api.write.mockResolvedValueOnce(saved(2));
    expect(await store().save(id)).toBe(true);
    expect(tabFor("a.ts")).toMatchObject({ problem: null, isDirty: false });
  });

  it("has nothing left to say once the user has undone the change", async () => {
    const id = await open("a.ts");
    type(id, "mine");
    api.write.mockRejectedValueOnce(new Error("no permission"));
    expect(await store().save(id)).toBe(false);
    type(id, "text of a.ts\n");
    expect(await store().save(id)).toBe(true);
    expect(tabFor("a.ts").problem).toBeNull();
    expect(api.write).toHaveBeenCalledTimes(1);
  });

  it("does not bring a tab back that was closed meanwhile", async () => {
    const id = await open("a.ts");
    type(id, "mine");
    const writing = deferred<Written>();
    api.write.mockReturnValueOnce(writing.promise);
    const saving = store().save(id);
    store().dropProject("shop");
    writing.resolve({ kind: "changed", file: fileOf("a.ts") });

    expect(await saving).toBe(false);
    expect(store().tabs).toEqual([]);
    expect(outsideOf(id)).toBeNull();
  });
});

describe("the area", () => {
  it("makes room for the terminals only when it covers them", async () => {
    await open("a.ts");
    expect(hidesTerminals()).toBe(false);
    revealTerminals();
    expect(store().isOpen).toBe(true);

    useEditorStore.setState({ covers: true });
    expect(hidesTerminals()).toBe(true);
    revealTerminals();
    expect(store().isOpen).toBe(false);
    expect(hidesTerminals()).toBe(false);
    expect(paths()).toEqual(["a.ts"]);
  });

  it("notes that it was opened last, not that it was closed", () => {
    useEditorStore.setState({ openedLast: "panel" });
    store().setOpen(false);
    expect(store()).toMatchObject({ isOpen: false, openedLast: "panel" });
    store().setOpen(true);
    expect(store()).toMatchObject({ isOpen: true, openedLast: "editor" });
  });

  it("saves its width and whether the tree is shown", () => {
    expect(store()).toMatchObject({ share: null, wantsTree: true });
    store().setShare(0.4);
    store().setWantsTree(false);
    expect(store()).toMatchObject({ share: 0.4, wantsTree: false });
    expect(saveSetting.mock.calls).toEqual([
      ["editor.share", 0.4],
      ["editor.tree", false],
    ]);
  });

  it("stays as the user set it when that cannot be saved", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    saveSetting.mockRejectedValueOnce(new Error("the disk is full"));
    store().setShare(0.4);
    await vi.waitFor(() => expect(warn).toHaveBeenCalledOnce());
    expect(store().share).toBe(0.4);
  });

  it.each([
    [{ "editor.share": 0.3, "editor.tree": false }, 0.3, false],
    [{}, null, true],
    [{ "editor.share": 0, "editor.tree": "no" }, null, true],
    [{ "editor.share": 1, "editor.tree": null }, null, true],
    [{ "editor.share": Number.NaN, "editor.tree": 0 }, null, true],
    [{ "editor.share": "0.5" }, null, true],
  ])("takes only valid settings: %j", (settings, share, wantsTree) => {
    store().hydrate(settings);
    expect(store()).toMatchObject({ share, wantsTree });
    expect(saveSetting).not.toHaveBeenCalled();
  });
});
