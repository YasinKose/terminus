import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useGitStore } from "@/features/git/gitStore";
import type {
  EditorApi,
  EditorPlace,
  KnownFile,
  TextFile,
} from "@/lib/tauri/editor";
import type { GitApi } from "@/lib/tauri/git";
import { textOf, writeMine } from "@/test/unsavedFiles";
import {
  lastSeen,
  resetEditorForTests,
  tabOf,
  useEditorStore,
} from "./editorStore";
import { resetTreeForTests, useTreeStore } from "./treeStore";
import { LOOK_MS, useOutsideChanges } from "./useOutsideChanges";

const shop: EditorPlace = { projectId: "shop", root: "/shop" };
const fix: EditorPlace = { projectId: "shop", root: "/shop-fix" };
const blog: EditorPlace = { projectId: "blog", root: "/blog" };

/** By absolute path; what is not here is not there. */
let disk: Record<string, TextFile>;
let versions: number;

function put(path: string, text: string, more: Partial<TextFile> = {}): void {
  const number = (versions += 1);
  disk[path] = {
    path: path.slice(path.indexOf("/", 1) + 1),
    text,
    version: `v${number}`,
    stamp: `s${number}`,
    lineEnding: "lf",
    hasBom: false,
    byteSize: text.length,
    readOnly: null,
    ...more,
  };
}

const look = vi.fn<EditorApi["look"]>();
const read = vi.fn<EditorApi["read"]>();
const write = vi.fn<EditorApi["write"]>();
const list = vi.fn<EditorApi["list"]>();
const status = vi.fn<GitApi["status"]>();

const lookNow: EditorApi["look"] = async ({ root }, files) =>
  files.map(({ path }) => {
    const file = disk[`${root}/${path}`];
    return {
      path,
      stamp: file?.stamp ?? null,
      version: file?.version ?? null,
    };
  });

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((onValue) => {
    resolve = onValue;
  });
  return { promise, resolve };
}

const store = () => useEditorStore.getState();
async function open(path: string, place = shop): Promise<string> {
  await store().openFile(place, path);
  return store().tabs.at(-1)!.id;
}
const after = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
const focusWindow = () =>
  act(async () => {
    window.dispatchEvent(new Event("focus"));
    await vi.advanceTimersByTimeAsync(0);
  });
/** The paths of each question, by its root. */
const asked = () =>
  look.mock.calls.map(([{ root }, files]) => [
    root,
    ...files.map(({ path }) => path),
  ]);

type Shown = { projectId?: string; place?: EditorPlace; isShown?: boolean };
async function show(first: Shown = {}) {
  const hook = renderHook(
    ({ projectId = "shop", place = shop, isShown = true }: Shown) =>
      useOutsideChanges(projectId, place, isShown),
    { initialProps: first },
  );
  await after(0);
  return {
    ...hook,
    change: async (next: Shown) => {
      hook.rerender(next);
      await after(0);
    },
  };
}

beforeEach(() => {
  vi.useFakeTimers();
  resetEditorForTests();
  resetTreeForTests();
  useGitStore.setState(useGitStore.getInitialState(), true);
  vi.resetAllMocks();
  versions = 0;
  disk = {};
  for (const path of ["/shop/a.ts", "/shop/b.ts", "/shop-fix/a.ts"]) {
    put(path, `text of ${path}\n`);
  }
  put("/blog/post.md", "post\n");
  look.mockImplementation(lookNow);
  read.mockImplementation(async ({ root }, path) => {
    const file = disk[`${root}/${path}`];
    if (!file) throw { code: "FILE_OP_FAILED", message: "not there" };
    return file;
  });
  list.mockResolvedValue({ entries: [], isCut: false });
  status.mockResolvedValue({ files: [] } as unknown as Awaited<
    ReturnType<GitApi["status"]>
  >);
  store().setApi({ look, read, write, list });
  useGitStore.getState().setApi({ status } as Partial<GitApi> as GitApi);
});
afterEach(() => {
  expect(write).not.toHaveBeenCalled();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("looking", () => {
  it("begins at once, and goes on every two seconds", async () => {
    await open("a.ts");
    await open("a.ts", fix);
    await open("b.ts");
    await open("post.md", blog);
    await show();
    expect(asked()).toEqual([
      ["/shop", "a.ts", "b.ts"],
      ["/shop-fix", "a.ts"],
    ]);
    expect(look.mock.calls[0]).toEqual([
      shop,
      [
        { path: "a.ts", stamp: "s1", version: "v1" },
        { path: "b.ts", stamp: "s2", version: "v2" },
      ],
    ]);
    await after(LOOK_MS - 1);
    expect(look).toHaveBeenCalledTimes(2);
    await after(1);
    expect(look).toHaveBeenCalledTimes(4);
    await after(LOOK_MS);
    expect(look).toHaveBeenCalledTimes(6);
  });

  it("asks nobody without a file that has been read", async () => {
    read.mockReturnValueOnce(new Promise(() => {}));
    void store().openFile(shop, "a.ts");
    await show();
    await after(LOOK_MS);
    expect(look).not.toHaveBeenCalled();
  });

  it("comes at once with the focus of the window", async () => {
    await open("a.ts");
    await show();
    await after(500);
    await focusWindow();
    expect(look).toHaveBeenCalledTimes(2);
    // The two seconds begin again.
    await after(LOOK_MS - 1);
    expect(look).toHaveBeenCalledTimes(2);
    await after(1);
    expect(look).toHaveBeenCalledTimes(3);
  });

  it("never runs twice at a time, and rests longer after a slow one", async () => {
    await open("a.ts");
    const answer = deferred<KnownFile[]>();
    look.mockReturnValueOnce(answer.promise);
    await show();
    await after(LOOK_MS);
    await after(LOOK_MS);
    expect(look).toHaveBeenCalledOnce();
    answer.resolve(await lookNow(shop, [lastSeen(store().tabs[0]!)]));
    await after(0);
    // It took four seconds.
    await after(20 * 2 * LOOK_MS - 1);
    expect(look).toHaveBeenCalledOnce();
    await after(1);
    expect(look).toHaveBeenCalledTimes(2);
  });

  it("comes again after the one that ran while the window got the focus", async () => {
    await open("a.ts");
    const answer = deferred<KnownFile[]>();
    look.mockReturnValueOnce(answer.promise);
    await show();
    await after(LOOK_MS);
    await focusWindow();
    await focusWindow();
    expect(look).toHaveBeenCalledOnce();
    answer.resolve([{ path: "a.ts", stamp: "s1", version: "v1" }]);
    await after(0);
    expect(look).toHaveBeenCalledTimes(2);
    await after(LOOK_MS - 1);
    expect(look).toHaveBeenCalledTimes(2);
  });

  it("rests while the window or the area is hidden", async () => {
    await open("a.ts");
    const { change, unmount } = await show({ isShown: false });
    await after(LOOK_MS);
    await focusWindow();
    expect(look).not.toHaveBeenCalled();

    const visibility = vi
      .spyOn(document, "visibilityState", "get")
      .mockReturnValue("hidden");
    await change({});
    await after(3 * LOOK_MS);
    expect(look).not.toHaveBeenCalled();
    visibility.mockReturnValue("visible");
    await after(LOOK_MS);
    expect(look).toHaveBeenCalledOnce();

    await change({ isShown: false });
    await after(3 * LOOK_MS);
    expect(look).toHaveBeenCalledOnce();
    await change({});
    expect(look).toHaveBeenCalledTimes(2);
    unmount();
    await after(3 * LOOK_MS);
    expect(look).toHaveBeenCalledTimes(2);
  });

  it("goes to another project at once, whatever the one before waits for", async () => {
    const a = await open("a.ts");
    const post = await open("post.md", blog);
    const answer = deferred<KnownFile[]>();
    look.mockReturnValueOnce(answer.promise);
    const { change } = await show();
    put("/blog/post.md", "newer");
    await change({ projectId: "blog", place: blog });
    expect(textOf(post)).toBe("newer");

    // It is not on screen any more.
    put("/shop/a.ts", "newer");
    answer.resolve(await lookNow(shop, [lastSeen(tabOf(a)!)]));
    await after(0);
    expect(read).not.toHaveBeenCalledTimes(4);
    expect(textOf(a)).toBe("text of /shop/a.ts\n");
    await after(LOOK_MS);
    expect(asked().at(-1)).toEqual(["/blog", "post.md"]);
  });

  it("is quiet when it fails, and tries again", async () => {
    const [a, b] = [await open("a.ts"), await open("a.ts", fix)];
    look.mockImplementation(async (place, files) => {
      if (place.root === "/shop") {
        throw { code: "FILE_DENIED", message: "not a folder" };
      }
      return lookNow(place, files);
    });
    put("/shop/a.ts", "newer");
    put("/shop-fix/a.ts", "newer");
    await show();
    expect(textOf(b)).toBe("newer");
    expect(tabOf(a)).toMatchObject({ outside: null, problem: null });
    look.mockImplementation(lookNow);
    read.mockRejectedValueOnce(new Error("busy"));
    await after(LOOK_MS);
    expect(tabOf(a)).toMatchObject({ outside: null, problem: null });
    await after(LOOK_MS);
    expect(textOf(a)).toBe("newer");
  });
});

describe("a changed file", () => {
  it("is the only one that is read", async () => {
    const ids: string[] = [];
    for (let number = 0; number < 10; number += 1) {
      put(`/shop/${number}.ts`, `${number}`);
      ids.push(await open(`${number}.ts`));
    }
    read.mockClear();
    put("/shop/7.ts", "newer");
    await show();
    expect(read).toHaveBeenCalledExactlyOnceWith(shop, "7.ts");
    expect(ids.map(textOf).join()).toBe("0,1,2,3,4,5,6,newer,8,9");
    // The new one is known now.
    await after(LOOK_MS);
    expect(read).toHaveBeenCalledOnce();
  });

  it("is not read when it was only touched", async () => {
    const a = await open("a.ts");
    writeMine(a);
    read.mockClear();
    disk["/shop/a.ts"] = { ...disk["/shop/a.ts"]!, stamp: "touched" };
    await show();
    expect(read).not.toHaveBeenCalled();
    expect(tabOf(a)).toMatchObject({
      stamp: "touched",
      accepted: "v1",
      outside: null,
    });
  });

  it("is not read again while its question is open", async () => {
    const a = await open("a.ts");
    writeMine(a);
    read.mockClear();
    put("/shop/a.ts", "theirs");
    await show();
    const { outside } = tabOf(a)!;
    expect(outside).toMatchObject({ kind: "changed", version: "v5" });
    await after(3 * LOOK_MS);
    expect(read).toHaveBeenCalledOnce();
    expect(tabOf(a)!.outside).toBe(outside);

    put("/shop/a.ts", "theirs again");
    await after(LOOK_MS);
    expect(tabOf(a)!.outside).toMatchObject({ version: "v6" });
    expect(textOf(a)).toBe("text of /shop/a.ts\nmine");
  });

  it("follows somebody who writes it every second", async () => {
    const a = await open("a.ts");
    await show();
    for (let second = 0; second < 8; second += 1) {
      put("/shop/a.ts", `second ${second}`);
      await after(1000);
    }
    await after(LOOK_MS);
    expect(textOf(a)).toBe("second 7");
    expect(tabOf(a)).toMatchObject({ isDirty: false, outside: null });
  });

  it("replaces nothing that is typed while it is read", async () => {
    const a = await open("a.ts");
    const answer = deferred<TextFile>();
    read.mockReturnValueOnce(answer.promise);
    put("/shop/a.ts", "theirs");
    await show();
    writeMine(a);
    answer.resolve(disk["/shop/a.ts"]!);
    await after(0);
    expect(textOf(a)).toBe("text of /shop/a.ts\nmine");
    expect(tabOf(a)!.outside).toMatchObject({ kind: "changed" });
  });

  it("is shown as it was read, when it changed once more since the look", async () => {
    const a = await open("a.ts");
    look.mockImplementationOnce(async (place, files) => {
      put("/shop/a.ts", "first");
      const found = await lookNow(place, files);
      put("/shop/a.ts", "second");
      return found;
    });
    await show();
    expect(textOf(a)).toBe("second");
    expect(tabOf(a)).toMatchObject({ accepted: "v6", stamp: "s6" });
  });

  describe("is an old answer", () => {
    /** Asks, and lets something happen before the answer comes. */
    async function answerLate(
      call: "look" | "read",
      id: string,
      meanwhile: () => Promise<void> | void,
    ) {
      put("/shop/a.ts", "theirs");
      const looking = deferred<KnownFile[]>();
      const reading = deferred<TextFile>();
      const found = await lookNow(shop, [lastSeen(tabOf(id)!)]);
      if (call === "look") look.mockReturnValueOnce(looking.promise);
      else read.mockReturnValueOnce(reading.promise);
      await show();
      await act(async () => meanwhile());
      looking.resolve(found);
      reading.resolve({ ...disk["/shop/a.ts"]! });
      await after(0);
    }

    it.each(["look", "read"] as const)(
      "when the tab was closed since: %s",
      async (call) => {
        const a = await open("a.ts");
        await answerLate(call, a, () => store().dropTab(a));
        expect(store().tabs).toEqual([]);
        expect(textOf(a)).toBeUndefined();
      },
    );

    it.each(["look", "read"] as const)(
      "when the file was saved since: %s",
      async (call) => {
        const a = await open("a.ts");
        writeMine(a);
        await answerLate(call, a, async () => {
          write.mockResolvedValueOnce({
            kind: "saved",
            version: "v9",
            stamp: "s9",
          });
          await store().save(a);
        });
        expect(tabOf(a)).toMatchObject({
          accepted: "v9",
          stamp: "s9",
          outside: null,
          isDirty: false,
        });
        expect(textOf(a)).toBe("text of /shop/a.ts\nmine");
        write.mockClear();
      },
    );

    it.each(["look", "read"] as const)(
      "when the file is being saved: %s",
      async (call) => {
        const a = await open("a.ts");
        writeMine(a);
        await answerLate(call, a, () => {
          write.mockReturnValueOnce(new Promise(() => {}));
          void store().save(a);
        });
        expect(tabOf(a)).toMatchObject({ isSaving: true, outside: null });
        write.mockClear();
      },
    );

    it.each(["look", "read"] as const)(
      "when the files are being closed: %s",
      async (call) => {
        const a = await open("a.ts");
        const closing = [{ projectId: "shop", givenUp: [] }];
        await answerLate(call, a, () => useEditorStore.setState({ closing }));
        expect(textOf(a)).toBe("text of /shop/a.ts\n");
      },
    );
  });
});

describe("a file that is gone", () => {
  it("is not called deleted when it is only written anew", async () => {
    const a = await open("a.ts");
    writeMine(a);
    await show();
    const outsides: unknown[] = [];
    const stop = useEditorStore.subscribe(() =>
      outsides.push(tabOf(a)?.outside),
    );
    const before = disk["/shop/a.ts"]!;
    delete disk["/shop/a.ts"];
    await after(LOOK_MS);
    disk["/shop/a.ts"] = { ...before, stamp: "s8" };
    await after(LOOK_MS);
    stop();
    expect(tabOf(a)).toMatchObject({ stamp: "s8", accepted: "v1" });
    expect(outsides.filter(Boolean)).toEqual([]);
  });

  it("is looked for once more soon, and then said to be deleted", async () => {
    const a = await open("a.ts");
    await show();
    delete disk["/shop/a.ts"];
    await after(LOOK_MS);
    expect(tabOf(a)!.outside).toBeNull();
    await after(LOOK_MS / 2);
    expect(tabOf(a)).toMatchObject({
      outside: { kind: "deleted" },
      stamp: null,
    });
    expect(textOf(a)).toBe("text of /shop/a.ts\n");
    const count = look.mock.calls.length;
    await after(LOOK_MS);
    expect(look).toHaveBeenCalledTimes(count + 1);

    put("/shop/a.ts", "back");
    await after(LOOK_MS);
    expect(textOf(a)).toBe("back");
    expect(tabOf(a)).toMatchObject({ outside: null, stamp: "s5" });
  });

  it("is nothing else when it went between the look and the read", async () => {
    const a = await open("a.ts");
    put("/shop/a.ts", "theirs");
    const inLastCommit = {
      ...disk["/shop/a.ts"]!,
      text: "of the last commit",
      version: null,
      stamp: null,
      readOnly: "deleted" as const,
    };
    read.mockResolvedValueOnce(inLastCommit);
    await show();
    expect(textOf(a)).toBe("text of /shop/a.ts\n");
    expect(tabOf(a)!.outside).toBeNull();
    await after(LOOK_MS);
    expect(textOf(a)).toBe("theirs");
  });
});

describe("the tree", () => {
  type Status = Awaited<ReturnType<GitApi["status"]>>;
  const clean = { files: [] } as unknown as Status;

  it("is read as often as the files, and rests longer after a slow Git", async () => {
    const a = await open("a.ts");
    await show();
    expect(status).not.toHaveBeenCalled();
    useTreeStore.getState().show(shop);
    const git = deferred<Status>();
    status.mockReturnValueOnce(git.promise);
    put("/shop/a.ts", "newer");
    await after(LOOK_MS);
    expect(list).toHaveBeenCalledExactlyOnceWith(shop, "");
    expect(status).toHaveBeenCalledExactlyOnceWith("/shop");
    expect(textOf(a)).toBe("newer");

    // Git takes four seconds, and then the tree has a rest. The files have not.
    for (const text of ["second", "third"]) {
      put("/shop/a.ts", text);
      await after(LOOK_MS);
      expect(textOf(a)).toBe(text);
    }
    git.resolve(clean);
    await after(0);
    look.mockClear();
    await after(20 * 2 * LOOK_MS - 1);
    expect(status).toHaveBeenCalledOnce();
    expect(look.mock.calls.length).toBeGreaterThanOrEqual(39);
    await after(1);
    expect(status).toHaveBeenCalledTimes(2);
    await after(LOOK_MS);
    expect(status).toHaveBeenCalledTimes(3);
  });

  it("is read as before while the files are slow", async () => {
    await open("a.ts");
    look.mockReturnValue(new Promise(() => {}));
    useTreeStore.getState().show(shop);
    await show();
    await after(3 * LOOK_MS);
    expect(look).toHaveBeenCalledOnce();
    expect(status).toHaveBeenCalledTimes(4);
  });

  it("is read also without an open file", async () => {
    useTreeStore.getState().show(shop);
    await show();
    await after(LOOK_MS);
    await focusWindow();
    expect(status).toHaveBeenCalledTimes(3);
    expect(look).not.toHaveBeenCalled();
  });
});
