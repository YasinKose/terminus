import { undo } from "@codemirror/commands";
import type { Transaction } from "@codemirror/state";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { toast } from "sonner";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useProjectStore } from "@/features/projects/projectStore";
import i18n from "@/i18n";
import type { ProjectRecord } from "@/lib/tauri/contracts";
import type { EditorApi, Written } from "@/lib/tauri/editor";
import {
  openUnsaved,
  stubEditorApi,
  textOf,
  writeMine,
} from "@/test/unsavedFiles";
import { setState, stateOf } from "./documents";
import {
  editorApi,
  resetEditorForTests,
  unsavedTabs,
  useEditorStore,
} from "./editorStore";
import { UnsavedDialog } from "./UnsavedDialog";

const saved: Written = { kind: "saved", version: "v2", stamp: "s2" };
const write = vi.fn<EditorApi["write"]>();
const onSettled = vi.fn<(discarded: string[]) => void>();
const onCancel = vi.fn();
const selectProject = vi.fn(async (activeProjectId: string) =>
  useProjectStore.setState({ activeProjectId }),
);
let toastError: ReturnType<typeof vi.spyOn>;

const store = () => useEditorStore.getState();
const written = () => write.mock.calls.map(([, path]) => path);

const show = (tabIds: string[]) =>
  render(
    <UnsavedDialog
      tabIds={tabIds}
      onSettled={onSettled}
      onCancel={onCancel}
    />,
  );
const button = (name: string) => screen.getByRole("button", { name });
const names = () =>
  screen.getAllByRole("listitem").map((item) => item.textContent);

beforeEach(() => {
  vi.clearAllMocks();
  resetEditorForTests();
  write.mockReset().mockResolvedValue(saved);
  stubEditorApi({ write });
  useProjectStore.setState({
    activeProjectId: "shop",
    projects: ["shop", "blog"].map(
      (id) => ({ id, displayName: `The ${id}` }) as ProjectRecord,
    ),
    selectProject,
  });
  toastError = vi.spyOn(toast, "error").mockReturnValue("");
});
afterEach(() => {
  vi.useRealTimers();
  useProjectStore.setState(useProjectStore.getInitialState(), true);
});

it("saves everything with the first key, and closes nothing itself", async () => {
  const ids = await openUnsaved("shop", "src/a.ts", "b.ts");
  show(ids);
  expect(
    screen.getByRole("alertdialog", { name: "Save 2 files?" }),
  ).toBeVisible();
  expect(names()).toEqual(["src/a.ts", "b.ts"]);
  expect(button("Save")).toHaveFocus();
  await userEvent.keyboard("{Enter}");
  await waitFor(() => expect(onSettled).toHaveBeenCalledExactlyOnceWith([]));
  expect(written()).toEqual(["src/a.ts", "b.ts"]);
  expect(unsavedTabs()).toEqual([]);
  expect(store().tabs).toHaveLength(2);
  expect(onCancel).not.toHaveBeenCalled();
});

it("says which texts are given up, and writes nothing", async () => {
  const ids = await openUnsaved("shop", "a.ts", "b.ts");
  show(ids);
  await userEvent.click(button("Discard"));
  expect(onSettled).toHaveBeenCalledExactlyOnceWith(ids);
  expect(onCancel).not.toHaveBeenCalled();
  expect(write).not.toHaveBeenCalled();
  expect(ids.map(textOf)).toEqual(["text of a.ts\nmine", "text of b.ts\nmine"]);
});

it.each([
  ["Cancel", () => userEvent.click(button("Cancel"))],
  ["Escape", () => userEvent.keyboard("{Escape}")],
])("changes nothing with %s", async (_, answer) => {
  const [id] = await openUnsaved("shop", "src/a.ts");
  show([id!]);
  expect(screen.getByRole("alertdialog", { name: "Save a.ts?" })).toBeVisible();
  await answer();
  expect(onCancel).toHaveBeenCalledOnce();
  expect(onSettled).not.toHaveBeenCalled();
  expect(write).not.toHaveBeenCalled();
  expect(textOf(id!)).toBe("text of src/a.ts\nmine");
  expect(unsavedTabs()).toEqual([id]);
});

it("names the project only when there are several, and at most eight files", async () => {
  const paths = Array.from({ length: 8 }, (_, index) => `${index}.ts`);
  const posts = await openUnsaved("blog", "post.md", "about.md");
  const ids = await openUnsaved("shop", ...paths);
  const { unmount } = show(ids);
  expect(names()).toEqual(paths);
  expect(screen.queryByText(/more$/)).toBeNull();
  unmount();

  show([...posts, ...ids]);
  expect(screen.getByRole("alertdialog")).toHaveAccessibleName("Save 10 files?");
  expect(names()).toEqual([
    "post.mdThe blog",
    "about.mdThe blog",
    ...paths.slice(0, 6).map((path) => `${path}The shop`),
  ]);
  expect(screen.getByText("and 2 more")).toBeVisible();
});

describe("files with the same path in several worktrees", () => {
  const openIn = async (projectId: string, root: string, path: string) => {
    await store().openFile({ projectId, root }, path);
    const { id } = store().tabs.at(-1)!;
    writeMine(id);
    return id;
  };
  beforeEach(() =>
    useProjectStore.setState(({ projects }) => ({
      projects: projects.map((project) => ({
        ...project,
        canonicalPath: `/${project.id}`,
      })),
    })),
  );

  it("are told apart by the names of those", async () => {
    const ids = [
      await openIn("shop", "/shop", "src/a.ts"),
      await openIn("shop", "/w/shop-fix", "src/a.ts"),
      await openIn("shop", "/w/shop-fix", "src/b.ts"),
    ];
    const { unmount } = show(ids);
    expect(names()).toEqual(["src/a.tsThe shop", "src/a.tsshop-fix", "src/b.ts"]);
    unmount();

    show([...ids, await openIn("blog", "/blog", "src/a.ts")]);
    expect(names()).toEqual([
      "src/a.tsThe shop",
      "src/a.tsThe shop · shop-fix",
      "src/b.tsThe shop",
      "src/a.tsThe blog",
    ]);
  });

  it("are told apart by their folders when those have one name", async () => {
    show([
      await openIn("shop", "/shop", "a.ts"),
      await openIn("shop", "/w/1/shop", "a.ts"),
      await openIn("shop", "/w/2/shop", "a.ts"),
    ]);
    expect(names()).toEqual([
      "a.tsThe shop",
      "/w/1/shop/a.tsshop",
      "/w/2/shop/a.tsshop",
    ]);
  });
});

it("has its words in Turkish", async () => {
  await i18n.changeLanguage("tr");
  const [id] = await openUnsaved("shop", "a.ts");
  show([id!]);
  expect(
    screen.getByRole("alertdialog", { name: "a.ts kaydedilsin mi?" }),
  ).toBeVisible();
  const { getAllByRole } = within(screen.getByRole("alertdialog"));
  expect(getAllByRole("button").map((item) => item.textContent)).toEqual([
    "Değişiklikleri at",
    "İptal",
    "Kaydet",
  ]);
});

it.each<[string, () => Promise<Written>, RegExp]>([
  [
    "fails",
    async () => {
      throw new Error("disk full");
    },
    /disk full/,
  ],
  ["is refused", async () => ({ kind: "deleted" }), /deleted outside/],
])(
  "stops at the first file whose save %s, and shows it",
  async (_, answer, reason) => {
    const [a, b, c] = await openUnsaved("blog", "a.ts", "b.ts", "c.ts");
    // The area is closed, with another project on screen.
    store().setOpen(false);
    write.mockResolvedValueOnce(saved).mockImplementationOnce(answer);
    show([a!, b!, c!]);
    await userEvent.click(button("Save"));
    await waitFor(() => expect(onCancel).toHaveBeenCalledOnce());
    expect(onSettled).not.toHaveBeenCalled();
    expect(written()).toEqual(["a.ts", "b.ts"]);
    expect(unsavedTabs()).toEqual([b, c]);
    expect(textOf(b!)).toBe("text of b.ts\nmine");
    expect(store()).toMatchObject({ isOpen: true, selected: { blog: b } });
    expect(selectProject).toHaveBeenCalledExactlyOnceWith("blog");
    expect(toastError).toHaveBeenCalledExactlyOnceWith(
      "b.ts was not saved",
      expect.objectContaining({ description: expect.stringMatching(reason) }),
    );
  },
);

it.each<[string, string | null, RegExp]>([
  ["was deleted", null, /deleted outside/],
  ["has another version", "theirs", /Choose first which version/],
])("writes nothing for a file that %s, and shows it", async (_, text, reason) => {
  const [id] = await openUnsaved("shop", "a.ts");
  const file = await editorApi().read({ projectId: "shop", root: "/shop" }, "a.ts");
  store().noteOutside(id!, text === null ? null : { ...file, text, version: "v5" });
  store().setOpen(false);
  show([id!]);
  await userEvent.click(button("Save"));
  await waitFor(() => expect(onCancel).toHaveBeenCalledOnce());
  expect(write).not.toHaveBeenCalled();
  expect(store()).toMatchObject({ isOpen: true, selected: { shop: id } });
  expect(textOf(id!)).toBe("text of a.ts\nmine");
  expect(toastError).toHaveBeenCalledExactlyOnceWith(
    "a.ts was not saved",
    expect.objectContaining({ description: expect.stringMatching(reason) }),
  );
});

it("says why a text cannot be saved that was brought back by undo", async () => {
  const [id] = await openUnsaved("shop", "a.ts");
  const mine = textOf(id!)!;
  const place = { projectId: "shop", root: "/shop" };
  const file = await editorApi().read(place, "a.ts");
  const theirs = { text: "theirs", version: "v5", readOnly: "noPermission" };
  store().noteOutside(id!, { ...file, ...theirs } as typeof file);
  store().takeOther(id!);
  const dispatch = ({ state }: Transaction) =>
    store().noteEdit(id!, setState(id!, state));
  undo({ state: stateOf(id!)!, dispatch });
  expect(textOf(id!)).toBe(mine);
  show([id!]);
  await userEvent.click(button("Save"));
  await waitFor(() => expect(onCancel).toHaveBeenCalledOnce());
  expect(write).not.toHaveBeenCalled();
  expect(textOf(id!)).toBe(mine);
  expect(toastError).toHaveBeenCalledExactlyOnceWith(
    "a.ts was not saved",
    expect.objectContaining({
      description: expect.stringMatching(/no permission.*cannot be saved/),
    }),
  );
});

it("shows the file also when its project cannot be noted as the last one", async () => {
  const [id] = await openUnsaved("blog", "a.ts");
  write.mockResolvedValue({ kind: "deleted" });
  selectProject.mockRejectedValueOnce(new Error("no database"));
  store().setOpen(false);
  show([id!]);
  await userEvent.click(button("Save"));
  await waitFor(() => expect(onCancel).toHaveBeenCalledOnce());
  expect(store().isOpen).toBe(true);
  expect(toastError).toHaveBeenCalledTimes(2);
});

it("is not done while more was written meanwhile, and says so", async () => {
  const [id] = await openUnsaved("shop", "a.ts");
  write.mockImplementation(async () => {
    writeMine(id!);
    return saved;
  });
  show([id!]);
  await userEvent.click(button("Save"));
  await waitFor(() => expect(onCancel).toHaveBeenCalledOnce());
  expect(onSettled).not.toHaveBeenCalled();
  expect(toastError).toHaveBeenCalledExactlyOnceWith(
    "a.ts was not saved",
    expect.objectContaining({
      description: expect.stringMatching(/text was changed meanwhile/),
    }),
  );
});

it("can be answered also when files were closed since", async () => {
  const [a, b] = await openUnsaved("shop", "a.ts", "b.ts");
  const { unmount } = show([a!, b!]);
  act(() => store().dropTab(a!));
  expect(names()).toEqual(["a.ts", "b.ts"]);
  await userEvent.click(button("Save"));
  await waitFor(() => expect(onSettled).toHaveBeenCalledExactlyOnceWith([]));
  expect(written()).toEqual(["b.ts"]);
  unmount();

  onSettled.mockClear();
  const [c] = await openUnsaved("shop", "c.ts");
  show([c!]);
  act(() => store().dropProject("shop"));
  expect(screen.getByRole("alertdialog")).toHaveAccessibleName("Save c.ts?");
  await userEvent.click(button("Save"));
  await waitFor(() => expect(onSettled).toHaveBeenCalledExactlyOnceWith([]));
});

it("does not save with a key that is still held down", async () => {
  show(await openUnsaved("shop", "a.ts"));
  // Without that, a browser presses the button again and again.
  const enter = { key: "Enter", code: "Enter" };
  expect(fireEvent.keyDown(button("Save"), { ...enter, repeat: true })).toBe(
    false,
  );
  expect(fireEvent.keyDown(button("Save"), enter)).toBe(true);
});

it("waits for a save, but not for one that never ends", async () => {
  const ids = await openUnsaved("shop", "a.ts", "b.ts");
  let end = (_: Written) => {};
  write.mockReturnValueOnce(new Promise((resolve) => (end = resolve)));
  vi.useFakeTimers();
  const { unmount } = show(ids);
  const escape = () =>
    fireEvent.keyDown(document.activeElement ?? document.body, {
      key: "Escape",
    });
  fireEvent.click(button("Save"));
  for (const name of ["Discard", "Cancel", "Saving…"]) {
    expect(button(name)).toBeDisabled();
  }
  escape();
  expect(onCancel).not.toHaveBeenCalled();

  act(() => vi.advanceTimersByTime(5000));
  expect(button("Discard")).toBeDisabled();
  expect(button("Cancel")).toBeEnabled();
  expect(button("Cancel")).toHaveFocus();
  expect(screen.getByText(/takes unusually long/)).toBeVisible();
  escape();
  expect(onCancel).toHaveBeenCalledOnce();
  unmount();

  // Nothing else is written, and nobody is taken to another file by then.
  store().setOpen(false);
  await act(async () => end({ kind: "deleted" }));
  expect(written()).toEqual(["a.ts"]);
  expect(onSettled).not.toHaveBeenCalled();
  expect(onCancel).toHaveBeenCalledOnce();
  expect(store().isOpen).toBe(false);
  expect(unsavedTabs()).toEqual(ids);
});

describe("after Cancel while a save takes too long", () => {
  /** Save, until Cancel can be pressed, and Cancel. */
  async function cancelSlow(ids: string[]) {
    vi.useFakeTimers();
    const { unmount } = show(ids);
    fireEvent.click(button("Save"));
    await act(() => vi.advanceTimersByTimeAsync(5000));
    fireEvent.click(button("Cancel"));
    unmount();
    store().setOpen(false);
  }

  it("writes nothing that waited for an older save", async () => {
    const [id] = await openUnsaved("shop", "a.ts");
    let end = (_: Written) => {};
    write.mockReturnValueOnce(new Promise((resolve) => (end = resolve)));
    const older = store().save(id!);
    writeMine(id!);
    await cancelSlow([id!]);
    await act(async () => {
      end(saved);
      await older;
    });
    expect(written()).toEqual(["a.ts"]);
    expect(unsavedTabs()).toEqual([id]);
    // Nothing was tried, so there is nothing to say.
    expect(toastError).not.toHaveBeenCalled();
  });

  it("says nothing about a file that was closed since", async () => {
    const [id] = await openUnsaved("shop", "a.ts");
    let end = (_: Written) => {};
    write.mockReturnValueOnce(new Promise((resolve) => (end = resolve)));
    await cancelSlow([id!]);
    act(() => store().dropTab(id!));
    await act(async () => end({ kind: "deleted" }));
    expect(toastError).not.toHaveBeenCalled();
  });

  it("takes nobody to the file once its project is there", async () => {
    const [id] = await openUnsaved("blog", "a.ts");
    await openUnsaved("blog", "b.ts");
    write.mockResolvedValue({ kind: "deleted" });
    let arrive = () => {};
    selectProject.mockReturnValueOnce(
      new Promise((resolve) => (arrive = resolve)),
    );
    await cancelSlow([id!]);
    await act(async () => arrive());
    expect(store().isOpen).toBe(false);
    expect(store().selected.blog).not.toBe(id);
  });
});

it("counts a file that went while it was written as not saved", async () => {
  const [a, b] = await openUnsaved("shop", "a.ts", "b.ts");
  write.mockImplementationOnce(async () => {
    store().dropTab(a!);
    return { kind: "deleted" };
  });
  show([a!, b!]);
  await userEvent.click(button("Save"));
  await waitFor(() => expect(onCancel).toHaveBeenCalledOnce());
  expect(onSettled).not.toHaveBeenCalled();
  expect(written()).toEqual(["a.ts"]);
  expect(toastError).toHaveBeenCalledExactlyOnceWith(
    "a.ts was not saved",
    expect.objectContaining({ description: undefined }),
  );
});
