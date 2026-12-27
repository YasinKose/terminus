import { beforeEach, describe, expect, it, vi } from "vitest";
import { useGitStore } from "@/features/git/gitStore";
import type {
  EditorApi,
  EditorPlace,
  FolderEntry,
  FolderListing,
} from "@/lib/tauri/editor";
import type { GitApi, GitFileEntry } from "@/lib/tauri/git";
import { resetEditorForTests, useEditorStore } from "./editorStore";
import { resetTreeForTests, useTreeStore } from "./treeStore";

const shop: EditorPlace = { projectId: "p", root: "/shop" };
const fix: EditorPlace = { projectId: "p", root: "/shop-fix" };

const list = vi.fn<EditorApi["list"]>();
const status = vi.fn<GitApi["status"]>();
/** What is on the disk, by absolute path. A folder ends with "/". */
let disk: Record<string, string[]>;
let files: GitFileEntry[];

function listed(names: string[]): FolderListing {
  const entries = names.map((name): FolderEntry => ({
    name: name.replace(/\/$/, ""),
    isFolder: name.endsWith("/"),
    isIgnored: false,
    opens: true,
  }));
  return { entries, isCut: false };
}
const changed = (path: string, more: Partial<GitFileEntry> = {}) => ({
  path,
  status: "modified",
  staged: false,
  unstaged: true,
  untracked: false,
  ...more,
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((onValue, onError) => {
    resolve = onValue;
    reject = onError;
  });
  return { promise, resolve, reject };
}

const store = () => useTreeStore.getState();
const names = (path: string) =>
  store().folders[path]?.entries.map(({ name }) => name);
const asked = () => list.mock.calls.map(([, path]) => path);
const settle = () => new Promise((done) => setTimeout(done));

/** As `FileTree` does it. */
async function show(place: EditorPlace) {
  const end = store().show(place);
  await store().renew(place);
  return end;
}

beforeEach(() => {
  resetTreeForTests();
  resetEditorForTests();
  useGitStore.setState(useGitStore.getInitialState(), true);
  disk = {
    "/shop/": ["src/", "test/", "README.md"],
    "/shop/src": ["ui/", "app.ts"],
    "/shop/src/ui": ["Row.tsx"],
    "/shop/test": [],
    "/shop-fix/": ["src/", "FIX.md"],
    "/shop-fix/src": ["fixed.ts"],
  };
  files = [];
  list.mockReset().mockImplementation(async ({ root }, path) => {
    const found = disk[`${root}/${path}`];
    if (!found) throw { code: "FILE_OP_FAILED", message: `list ${path}` };
    return listed(found);
  });
  status.mockReset().mockImplementation(async () => ({
    isRepo: true,
    commitKey: "key",
    branch: "main",
    detachedAt: null,
    upstream: null,
    ahead: 0,
    behind: 0,
    files,
    hasConflicts: false,
  }));
  useEditorStore.getState().setApi({ list } as Partial<EditorApi> as EditorApi);
  useGitStore.getState().setApi({ status } as Partial<GitApi> as GitApi);
});

describe("folders", () => {
  it("are read when they are opened, not before", async () => {
    await show(shop);
    expect(asked()).toEqual([""]);
    expect(names("")).toEqual(["src", "test", "README.md"]);
    await store().toggle("src");
    expect(asked()).toEqual(["", "src"]);
    expect(names("src")).toEqual(["ui", "app.ts"]);
    expect(store().opened).toEqual({ src: true });
  });

  it("are read again when they are opened again", async () => {
    await show(shop);
    await store().toggle("src");
    await store().toggle("src");
    expect(store().opened).toEqual({});
    expect(asked()).toEqual(["", "src"]);
    disk["/shop/src"] = ["new.ts"];
    await store().toggle("src");
    expect(names("src")).toEqual(["new.ts"]);
  });

  it("come with the opened ones in them", async () => {
    await show(shop);
    await store().toggle("src");
    await store().toggle("src/ui");
    await store().toggle("src");
    list.mockClear();
    disk["/shop/src/ui"] = ["Cell.tsx"];
    await store().toggle("src");
    expect(asked().sort()).toEqual(["src", "src/ui"]);
    expect(names("src/ui")).toEqual(["Cell.tsx"]);
  });

  it("may be opened quickly one after the other", async () => {
    await show(shop);
    const readings = [deferred<FolderListing>(), deferred<FolderListing>()];
    for (const { promise } of readings) list.mockReturnValueOnce(promise);
    void store().toggle("src");
    void store().toggle("test");
    readings[1]!.resolve(listed(["b.ts"]));
    readings[0]!.resolve(listed(["a.ts"]));
    await settle();
    expect([names("src"), names("test")]).toEqual([["a.ts"], ["b.ts"]]);
  });

  it("keep the newest answer, whichever comes last", async () => {
    await show(shop);
    const late = deferred<FolderListing>();
    list.mockReturnValueOnce(late.promise);
    void store().toggle("src");
    await store().renew(shop);
    expect(names("src")).toEqual(["ui", "app.ts"]);
    late.resolve(listed(["old.ts"]));
    await settle();
    expect(names("src")).toEqual(["ui", "app.ts"]);
  });

  it("stay closed when they were closed before the answer", async () => {
    await show(shop);
    const late = deferred<FolderListing>();
    list.mockReturnValueOnce(late.promise);
    void store().toggle("src");
    void store().toggle("src");
    late.reject(new Error("no permission"));
    await settle();
    expect(store().opened).toEqual({});
    expect(store().problems).toEqual({});
  });

  it("have any name", async () => {
    disk["/shop/"] = ["__proto__/", "constructor/", "a\nb/"];
    await show(shop);
    for (const name of ["__proto__", "constructor", "a\nb"]) {
      disk[`/shop/${name}`] = ["in.ts"];
      await store().toggle(name);
      expect(Object.keys(store().opened)).toEqual([name]);
      expect(Object.keys(store().folders)).toContain(name);
      await store().toggle(name);
      expect(Object.keys(store().opened)).toEqual([]);
    }
  });
});

describe("a folder that cannot be read", () => {
  const denied = { code: "FILE_OP_FAILED", message: "Permission denied" };

  it("says why, until it can be read", async () => {
    await show(shop);
    const before = list.getMockImplementation()!;
    list.mockImplementation(async (place, path) => {
      if (path === "src") throw denied;
      return before(place, path);
    });
    await store().toggle("src");
    expect(store().opened).toEqual({ src: true });
    expect(store().problems).toEqual({ src: "Permission denied" });

    list.mockImplementation(before);
    await store().renew(shop);
    expect(store().problems).toEqual({});
    expect(names("src")).toEqual(["ui", "app.ts"]);
  });

  it("is closed when it is gone, and so is all in it", async () => {
    await show(shop);
    await store().toggle("src");
    await store().toggle("src/ui");
    disk["/shop/"] = ["test/", "README.md"];
    delete disk["/shop/src"];
    delete disk["/shop/src/ui"];
    await store().renew(shop);
    expect(store().opened).toEqual({});
    expect(store().problems).toEqual({});
    expect(Object.keys(store().folders)).toEqual([""]);
  });

  it("is closed as well when that shows only as it is opened", async () => {
    await show(shop);
    const problems: object[] = [];
    const stop = useTreeStore.subscribe((now) => problems.push(now.problems));
    disk["/shop/"] = ["README.md"];
    delete disk["/shop/src"];
    await store().toggle("src");
    stop();
    expect(names("")).toEqual(["README.md"]);
    expect(store().opened).toEqual({});
    // No reason flashes up in between.
    expect(new Set(problems.flatMap(Object.keys))).toEqual(new Set());
  });

  it("is the worktree itself, and forgets nothing that was opened", async () => {
    await show(shop);
    await store().toggle("src");
    const before = list.getMockImplementation()!;
    list.mockRejectedValue({ code: "FILE_DENIED", message: "not a folder" });
    await store().renew(shop);
    expect(store().problems[""]).toMatch(/not there any more/);
    expect(store().opened).toEqual({ src: true });
    list.mockImplementation(before);
    await store().renew(shop);
    expect(store().problems).toEqual({});
    expect(names("src")).toEqual(["ui", "app.ts"]);
  });
});

describe("marks", () => {
  it("name the state of files, and the folders above them", async () => {
    files = [
      changed("src/ui/Row.tsx"),
      changed("src/new.ts", { status: "added", untracked: true }),
      changed("lib/gone.ts", { status: "deleted" }),
      changed("README.md", { status: "conflict" }),
    ];
    await show(shop);
    expect(store().marks).toEqual({
      "src/ui/Row.tsx": "modified",
      "src/ui": "inside",
      src: "inside",
      "src/new.ts": "untracked",
      "README.md": "conflict",
    });
    expect(status).toHaveBeenCalledExactlyOnceWith("/shop");
  });

  it("do not hold up the folders", async () => {
    status.mockReturnValue(new Promise(() => {}));
    store().show(shop);
    void store().renew(shop);
    await settle();
    expect(names("")).toEqual(["src", "test", "README.md"]);
  });

  it("stay after a look that failed, but not without a repository", async () => {
    files = [changed("a.ts")];
    await show(shop);
    status.mockRejectedValueOnce(new Error("busy"));
    await store().renew(shop);
    expect(store().marks).toEqual({ "a.ts": "modified" });
    status.mockRejectedValueOnce({ code: "GIT_PATH_DENIED", message: "" });
    await store().renew(shop);
    expect(store().marks).toEqual({});
  });

  it("never change what the Git panel knows", async () => {
    const before = useGitStore.getState();
    files = [changed("a.ts")];
    await show(shop);
    await store().renew(shop);
    expect(useGitStore.getState()).toBe(before);
    expect(useGitStore.getState().seen).toBe(before.seen);
  });
});

describe("renew", () => {
  it("reads all opened folders in sight, and closes none", async () => {
    await show(shop);
    await store().toggle("src");
    await store().toggle("src/ui");
    await store().toggle("test");
    await store().toggle("src");
    list.mockClear();
    disk["/shop/test"] = ["new.test.ts"];
    files = [changed("test/new.test.ts")];
    await store().renew(shop);
    expect(asked().sort()).toEqual(["", "test"]);
    expect(names("test")).toEqual(["new.test.ts"]);
    expect(store().marks).toHaveProperty("test", "inside");
    expect(store().opened).toEqual({ "src/ui": true, test: true });
  });

  it("changes nothing when nothing has changed", async () => {
    files = [changed("src/app.ts")];
    await show(shop);
    await store().toggle("src");
    const { folders, opened, marks, problems } = store();
    await store().renew(shop);
    expect(store().folders).toBe(folders);
    expect(store().opened).toBe(opened);
    expect(store().marks).toBe(marks);
    expect(store().problems).toBe(problems);
  });

  it("runs once at a time, and once more for who asks meanwhile", async () => {
    await show(shop);
    list.mockClear();
    status.mockClear();
    const first = deferred<Awaited<ReturnType<GitApi["status"]>>>();
    const { files: _files, ...clean } = await status("/shop");
    status.mockClear();
    status.mockReturnValueOnce(first.promise);
    const joined = [store().renew(shop), store().renew(shop, { joins: true })];
    // Saved since: what runs already may not have seen that.
    const later = [store().renew(shop), store().renew(shop)];
    files = [changed("a.ts")];
    await settle();
    expect(status).toHaveBeenCalledOnce();
    expect(list).toHaveBeenCalledOnce();

    first.resolve({ ...clean, files: [] });
    await Promise.all([...joined, ...later]);
    expect(status).toHaveBeenCalledTimes(2);
    expect(store().marks).toEqual({ "a.ts": "modified" });
    await store().renew(shop, { joins: true });
    expect(status).toHaveBeenCalledTimes(3);
  });

  it("does not wait for the look at another place", async () => {
    await show(shop);
    status.mockReturnValueOnce(new Promise(() => {}));
    void store().renew(shop);
    store().show(fix);
    await store().renew(fix);
    expect(names("")).toEqual(["src", "FIX.md"]);
  });

  it("is not for a place that is not shown any more", async () => {
    await show(shop);
    const end = store().show(fix);
    list.mockClear();
    await store().renew(shop);
    expect(list).not.toHaveBeenCalled();
    expect(store().place).toBe(fix);
    end();
    await store().renew(fix);
    expect(list).not.toHaveBeenCalled();
    expect(store().place).toBeNull();
  });

  it("does nothing while the project closes", async () => {
    await show(shop);
    list.mockClear();
    status.mockClear();
    useEditorStore.setState({ closing: [{ projectId: "p", givenUp: [] }] });
    await store().renew(shop);
    await store().toggle("src");
    expect(list).not.toHaveBeenCalled();
    expect(status).not.toHaveBeenCalled();
    expect(store().opened).toEqual({});

    // It begins while a folder is read that is gone.
    useEditorStore.setState({ closing: [] });
    delete disk["/shop/src"];
    const reading = store().toggle("src");
    useEditorStore.setState({ closing: [{ projectId: "p", givenUp: [] }] });
    await reading;
    expect(asked()).toEqual(["src"]);
  });
});

describe("another worktree", () => {
  it("has its own folders, and each remembers what was opened", async () => {
    await show(shop);
    await store().toggle("src");
    await show(fix);
    expect(names("")).toEqual(["src", "FIX.md"]);
    expect(store().opened).toEqual({});
    await store().toggle("src");
    await store().toggle("src");

    list.mockClear();
    store().show(shop);
    // There at once, and read again.
    expect(names("src")).toEqual(["ui", "app.ts"]);
    await store().renew(shop);
    expect(asked().sort()).toEqual(["", "src"]);
    expect(store().opened).toEqual({ src: true });
  });

  it("gets no late answer of the one before", async () => {
    await show(shop);
    const late = deferred<FolderListing>();
    const lateMarks = deferred<Awaited<ReturnType<GitApi["status"]>>>();
    list.mockReturnValueOnce(late.promise);
    status.mockReturnValueOnce(lateMarks.promise);
    const reading = store().renew(shop);
    store().show(fix);
    files = [changed("wrong.ts")];
    late.resolve(listed(["wrong.ts"]));
    lateMarks.resolve(await status("/shop"));
    await reading;
    // Not even until the own ones are there.
    expect(store().folders).toEqual({});
    expect(store().marks).toEqual({});
    files = [];
    await store().renew(fix);
    expect(names("")).toEqual(["src", "FIX.md"]);
    expect(store().marks).toEqual({});
  });

  it("is shown for another project of the same repository, too", async () => {
    await show(shop);
    await store().toggle("src");
    const other = { ...shop, projectId: "q" };
    await show(other);
    expect(store().opened).toEqual({ src: true });
    expect(list).toHaveBeenLastCalledWith(other, "src");
  });
});
