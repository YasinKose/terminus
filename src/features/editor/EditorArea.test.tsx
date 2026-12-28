import { undo } from "@codemirror/commands";
import {
  indentUnit,
  language,
  type LanguageSupport,
} from "@codemirror/language";
import { languages } from "@codemirror/language-data";
import { gotoLine, openSearchPanel } from "@codemirror/search";
import { EditorView } from "@codemirror/view";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { StrictMode, type ReactNode } from "react";
import { toast } from "sonner";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/components/ui/tooltip";
import { useProjectStore } from "@/features/projects/projectStore";
import { resetDefaultTerminalRuntimeRegistryForTests } from "@/features/terminal/runtime";
import { useUiStore } from "@/features/ui/uiStore";
import i18n from "@/i18n";
import type {
  EditorApi,
  EditorPlace,
  ReadOnlyReason,
  TextFile,
  Written,
} from "@/lib/tauri/editor";
import * as files from "@/lib/tauri/files";
import { tauriSettingsApi } from "@/lib/tauri/settings";
import { stubTerminal } from "@/test/terminalRuntime";
import { stubWorkspaceWidth } from "@/test/workspaceWidth";
import { indentIn } from "./CodeEditor";
import { stateOf } from "./documents";
import { EditorArea } from "./EditorArea";
import { resetEditorForTests, useEditorStore } from "./editorStore";
import { focusCode, focusEditor } from "./focusCode";

const shop: EditorPlace = { projectId: "shop", root: "/shop" };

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

const saved: Written = { kind: "saved", version: "v2", stamp: "s2" };

const api = {
  list: vi.fn<EditorApi["list"]>(),
  read: vi.fn<EditorApi["read"]>(),
  write: vi.fn<EditorApi["write"]>(),
  look: vi.fn<EditorApi["look"]>(),
};
let resizeTo: (width: number) => void;
let saveSetting: ReturnType<typeof vi.spyOn>;
let toastError: ReturnType<typeof vi.spyOn>;

const store = () => useEditorStore.getState();

function idOf(path: string): string {
  const tab = store().tabs.find((tab) => tab.path === path);
  if (!tab) throw new Error(`no tab for ${path}`);
  return tab.id;
}

const area = () => (
  <TooltipProvider>
    <main id="workspace-main">
      <button type="button">elsewhere</button>
      <EditorArea projectId="shop" sessionId={null} />
    </main>
  </TooltipProvider>
);

async function open(...paths: string[]): Promise<void> {
  for (const path of paths) await act(() => store().openFile(shop, path));
}

async function show(...paths: string[]) {
  await open(...paths);
  return render(area());
}

function view(): EditorView {
  const code = document.querySelector<HTMLElement>("[data-editor-code]");
  const found = code && EditorView.findFromDOM(code);
  if (!found) throw new Error("no code is shown");
  return found;
}

/** Lines of 20 px in a view of 400 px, for a CodeMirror that has to scroll. */
function stubCodeLayout(): void {
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(400);
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(
    function (this: Element) {
      const isContent = this.classList.contains("cm-content");
      const isLine = this.classList.contains("cm-line");
      const top = isContent ? -(this.parentElement?.scrollTop ?? 0) : 0;
      const height = isContent ? 10_000 : isLine ? 20 : 400;
      return new DOMRect(0, top, 400, height);
    },
  );
}

/** After CodeMirror has measured what it shows. */
const placed = () =>
  act(async () => {
    await new Promise((done) => requestAnimationFrame(done));
    await new Promise((done) => requestAnimationFrame(done));
  });

const shownText = () => view().state.doc.toString();

/** At the end of the text. */
function type(text: string): void {
  const { length } = view().state.doc;
  act(() =>
    view().dispatch({
      changes: { from: length, insert: text },
      selection: { anchor: length + text.length },
      userEvent: "input.type",
    }),
  );
}

const tab = (name: string | RegExp) => screen.getByRole("tab", { name });
const names = () =>
  screen.queryAllByRole("tab").map((element) => element.textContent);
const footer = () => document.querySelector("footer")!;
const held = (key: string) => ({ key, code: key, repeat: true });
const saveKeys = () =>
  fireEvent.keyDown(view().contentDOM, {
    key: "s",
    code: "KeyS",
    ctrlKey: true,
  });

beforeEach(() => {
  resetEditorForTests();
  for (const mock of Object.values(api)) mock.mockReset();
  api.read.mockImplementation(async (_, path) => fileOf(path));
  store().setApi(api);
  useUiStore.setState({
    sidePanel: null,
    gitPanelOpen: false,
    panelHoldsWork: false,
    previewed: null,
  });
  useProjectStore.setState({ activeProjectId: "shop" });
  resizeTo = stubWorkspaceWidth(1000);
  saveSetting = vi
    .spyOn(tauriSettingsApi, "saveSetting")
    .mockResolvedValue(undefined);
  toastError = vi.spyOn(toast, "error").mockReturnValue("");
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("tabs", () => {
  it("are a list of tabs with the code as their panel", async () => {
    await show("src/a.ts", "b.ts");
    const list = screen.getByRole("tablist", { name: "Open files" });
    expect(within(list).getAllByRole("tab")).toHaveLength(2);
    expect(tab("a.ts")).toHaveAttribute("aria-selected", "false");
    expect(tab("b.ts")).toHaveAttribute("aria-selected", "true");
    // One stop for the Tab key, the others with the arrows.
    expect(tab("a.ts")).toHaveAttribute("tabindex", "-1");
    expect(tab("b.ts")).toHaveAttribute("tabindex", "0");
    expect(screen.getByRole("tabpanel", { name: "b.ts" })).toContainElement(
      view().dom,
    );
    expect(tab("a.ts")).toHaveAttribute("title", "src/a.ts");
  });

  it("show one text after the other in the same view", async () => {
    await show("a.ts", "b.ts");
    const { dom } = view();
    expect(shownText()).toBe("text of b.ts\n");
    type("mine");

    await userEvent.click(tab("a.ts"));
    expect(view().dom).toBe(dom);
    expect(shownText()).toBe("text of a.ts\n");
    // What was done in the other one cannot be undone here.
    act(() => void undo(view()));
    expect(shownText()).toBe("text of a.ts\n");

    await userEvent.click(tab(/^b\.ts/));
    expect(shownText()).toBe("text of b.ts\nmine");
    act(() => void undo(view()));
    expect(shownText()).toBe("text of b.ts\n");
  });

  it("say which text is not saved", async () => {
    await show("a.ts");
    type("x");
    expect(tab("a.ts, not saved")).toBeInTheDocument();
    act(() => void undo(view()));
    expect(tab("a.ts")).toBeInTheDocument();
  });

  it("move with the arrows, Home, and End, and keep the keyboard", async () => {
    await show("a.ts", "b.ts", "c.ts");
    act(() => tab("c.ts").focus());
    for (const [key, name] of [
      ["ArrowRight", "a.ts"],
      ["ArrowLeft", "c.ts"],
      ["ArrowLeft", "b.ts"],
      ["Home", "a.ts"],
      ["End", "c.ts"],
    ] as const) {
      await userEvent.keyboard(`{${key}}`);
      expect(tab(name)).toHaveFocus();
      expect(tab(name)).toHaveAttribute("aria-selected", "true");
    }
    expect(shownText()).toBe("text of c.ts\n");
  });

  it("give the keyboard to the code when they are clicked", async () => {
    await show("a.ts", "b.ts");
    await userEvent.click(tab("a.ts"));
    expect(view().contentDOM).toHaveFocus();
    expect(shownText()).toBe("text of a.ts\n");
  });

  it("close with their button and with Delete", async () => {
    await show("a.ts", "b.ts", "c.ts");
    await userEvent.click(screen.getByRole("button", { name: "Close a.ts" }));
    expect(names()).toEqual(["b.ts", "c.ts"]);
    act(() => tab("c.ts").focus());
    await userEvent.keyboard("{Delete}");
    expect(names()).toEqual(["b.ts"]);
    expect(tab("b.ts")).toHaveFocus();
    expect(shownText()).toBe("text of b.ts\n");
    await userEvent.keyboard("{Delete}");
    expect(names()).toEqual([]);
    expect(screen.getByText(/Choose a file in the tree/)).toBeVisible();
  });

  it("stay while their text is not saved, and are asked about", async () => {
    await show("a.ts");
    type("x");
    await userEvent.click(screen.getByRole("button", { name: "Close a.ts" }));
    expect(names()).toEqual(["a.ts, not saved"]);
    expect(shownText()).toBe("text of a.ts\nx");
    expect(store().closingTab).toBe(idOf("a.ts"));
  });

  it("keep the one that is shown in sight", async () => {
    const inSight: (string | null)[] = [];
    Element.prototype.scrollIntoView = function (this: Element) {
      inSight.push(this.textContent);
    };
    try {
      await show("a.ts", "b.ts");
      expect(inSight.at(-1)).toBe("b.ts");
      act(() => store().selectTab(idOf("a.ts")));
      expect(inSight.at(-1)).toBe("a.ts");
    } finally {
      Reflect.deleteProperty(Element.prototype, "scrollIntoView");
    }
  });

  it("belong to their project", async () => {
    await show("a.ts");
    await act(() =>
      store().openFile({ projectId: "blog", root: "/blog" }, "post.md"),
    );
    expect(names()).toEqual(["a.ts"]);
    expect(shownText()).toBe("text of a.ts\n");
  });
});

describe("the code", () => {
  it("keeps the text over closing and opening the area", async () => {
    const { unmount } = await show("a.ts");
    type("mine");
    unmount();
    expect(stateOf(idOf("a.ts"))?.doc.toString()).toBe("text of a.ts\nmine");
    render(area());
    expect(shownText()).toBe("text of a.ts\nmine");
    act(() => void undo(view()));
    expect(shownText()).toBe("text of a.ts\n");
  });

  it("keeps the place where the user read", async () => {
    api.read.mockImplementation(async (_, path) =>
      fileOf(path, { text: "line\n".repeat(500) }),
    );
    stubCodeLayout();
    const top = () => {
      const { scrollDOM, state } = view();
      const { from } = view().lineBlockAtHeight(scrollDOM.scrollTop + 8);
      return state.doc.lineAt(from).number;
    };
    const { unmount } = await show("a.ts", "b.ts");
    await placed();
    view().scrollDOM.scrollTop = 1200;
    const inB = top();
    await userEvent.click(tab("a.ts"));
    await placed();
    expect(top()).toBe(1);
    view().scrollDOM.scrollTop = 300;
    const inA = top();
    expect([1 < inA, inA < inB]).toEqual([true, true]);
    await userEvent.click(tab("b.ts"));
    await placed();
    expect(top()).toBe(inB);

    unmount();
    render(area());
    await placed();
    expect(top()).toBe(inB);
    // Gone again before it was measured: that place is not the one of a.ts.
    act(() => store().selectTab(idOf("a.ts")));
    act(() => store().selectTab(idOf("b.ts")));
    act(() => store().selectTab(idOf("a.ts")));
    await placed();
    expect(top()).toBe(inA);
  });

  it("never gets the language of another tab, however late it comes", async () => {
    const python = languages.find(({ name }) => name === "Python")!;
    const support = await python.load();
    const late = deferred<LanguageSupport>();
    python.support = undefined;
    vi.spyOn(python, "load").mockReturnValue(late.promise);
    await show("notes.unknown", "a.py");
    await userEvent.click(tab("notes.unknown"));
    await act(async () => late.resolve(support));
    expect(view().state.facet(language)).toBeNull();

    await userEvent.click(tab("a.py"));
    await waitFor(() =>
      expect(view().state.facet(language)).toBe(support.language),
    );
  });

  it("indents with two spaces, or with tabs where the file does", async () => {
    api.read.mockImplementation(async (_, path) =>
      fileOf(path, {
        text: path === "Makefile" ? "all:\n\tpnpm build\n" : "a {\n  b\n}\n",
      }),
    );
    await show("a.css", "Makefile");
    expect(view().state.facet(indentUnit)).toBe("\t");
    await userEvent.click(tab("a.css"));
    expect(view().state.facet(indentUnit)).toBe("  ");
    expect(view().state.tabSize).toBe(2);
  });

  it.each([
    ["two tabs", "<body>\n\t\t<div>\n", "\t"],
    ["a tab and spaces", "a:\n\t  b\n", "\t"],
    ["four spaces", "a:\n    b\n", "  "],
    ["spaces and a tab", "a:\n  \tb\n", "  "],
    ["empty lines with tabs", "a:\n\t\t\n  b\n", "  "],
  ])("takes %s at the first indented line for what it is", async (_, text, unit) => {
    api.read.mockResolvedValue(fileOf("a.txt", { text }));
    await show("a.txt");
    expect(view().state.facet(indentUnit)).toBe(unit);
  });

  it("looks only once at every blank of a very long line", () => {
    expect(indentIn(" ".repeat(200_000))).toBe("  ");
    expect(indentIn(`${"\t".repeat(200_000)}\n\ta`)).toBe("\t");
  });

  it.each([
    ["the search", openSearchPanel],
    ["going to a line", gotoLine],
  ])("has a button that closes %s", async (_, openPanel) => {
    await show("a.ts");
    act(() => void openPanel(view()));
    const panel = document.querySelector<HTMLElement>(".cm-panel")!;
    await userEvent.click(within(panel).getByRole("button", { name: "Close" }));
    await waitFor(() => expect(document.querySelector(".cm-panel")).toBeNull());
  });

  it("names path, language, and place in the footer", async () => {
    await show("src/a.ts");
    expect(footer()).toHaveTextContent("src/a.ts");
    expect(footer()).toHaveTextContent("TypeScript");
    expect(within(footer()).getByText("1:1")).toBeVisible();
    type("ab");
    expect(within(footer()).getByText("2:3")).toBeVisible();
    await open("docker/Dockerfile", "notes.unknown");
    expect(footer()).toHaveTextContent("Plain text");
    await userEvent.click(tab("Dockerfile"));
    expect(footer()).toHaveTextContent("docker/Dockerfile");
    expect(footer()).toHaveTextContent("1:1");
    await userEvent.click(tab(/^a\.ts/));
    expect(within(footer()).getByText("2:3")).toBeVisible();
  });

  it("waits for a file, and shows why it could not be read", async () => {
    const reading = deferred<TextFile>();
    api.read.mockReturnValueOnce(reading.promise);
    void store().openFile(shop, "a.ts");
    render(area());
    expect(screen.getByRole("status")).toHaveTextContent("Loading a.ts");
    await act(async () => reading.reject(new Error("no such place")));
    expect(screen.getByText("a.ts could not be read")).toBeVisible();
    expect(screen.getByText("no such place")).toBeVisible();

    await userEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(shownText()).toBe("text of a.ts\n");
    expect(names()).toEqual(["a.ts"]);
  });

  it("keeps the keyboard while it tries again, until there is code", async () => {
    api.read.mockRejectedValueOnce(new Error("no such place"));
    await show("a.ts");
    const region = screen.getByRole("region", { name: "Editor" });
    const readings = [deferred<TextFile>(), deferred<TextFile>()];
    for (const { promise } of readings) api.read.mockReturnValueOnce(promise);
    const retry = async () => {
      act(() => screen.getByRole("button", { name: "Retry" }).focus());
      await userEvent.keyboard("{Enter}");
      expect(screen.getByRole("status")).toHaveTextContent("Loading a.ts");
      expect(region).toHaveFocus();
    };
    await retry();
    await act(async () => readings[0]!.reject(new Error("still not there")));
    expect(screen.getByText("still not there")).toBeVisible();
    expect(region).toHaveFocus();
    await retry();
    await act(async () => readings[1]!.resolve(fileOf("a.ts")));
    expect(view().contentDOM).toHaveFocus();
  });
});

describe("a file that cannot be changed", () => {
  const reasons: [ReadOnlyReason, RegExp][] = [
    ["tooLarge", /larger than 2 MiB/],
    ["notText", /not a UTF-8 text file/],
    ["mixedLineEndings", /line endings/],
    ["noPermission", /no permission/],
    ["deleted", /was deleted/],
  ];

  it.each(reasons)("says why: %s", async (readOnly, reason) => {
    const openFile = vi.spyOn(files, "openFile").mockReturnValue();
    api.read.mockResolvedValue(fileOf("src/a.ts", { readOnly }));
    await show("src/a.ts");
    expect(screen.getByText(reason)).toBeVisible();
    expect(footer()).toHaveTextContent("Read only");
    const button = screen.queryByRole("button", { name: "Open in my editor" });
    if (readOnly === "deleted") {
      // It is not on the disk.
      expect(button).toBeNull();
      return;
    }
    await userEvent.click(button!);
    expect(openFile).toHaveBeenCalledExactlyOnceWith({
      path: "/shop/src/a.ts",
    });
  });

  it("cannot be opened elsewhere when it is a deleted one that is too large", async () => {
    api.read.mockResolvedValue(
      fileOf("a.ts", { text: "", readOnly: "tooLarge", stamp: null }),
    );
    await show("a.ts");
    expect(screen.getByText(/larger than 2 MiB/)).toBeVisible();
    expect(
      screen.queryByRole("button", { name: "Open in my editor" }),
    ).toBeNull();
  });

  it("names its place as Windows does", async () => {
    const openFile = vi.spyOn(files, "openFile").mockReturnValue();
    api.read.mockResolvedValue(fileOf("src/a.ts", { readOnly: "notText" }));
    await act(() =>
      store().openFile({ projectId: "shop", root: "C:\\shop" }, "src/a.ts"),
    );
    render(area());
    await userEvent.click(
      screen.getByRole("button", { name: "Open in my editor" }),
    );
    expect(openFile).toHaveBeenCalledWith({ path: "C:\\shop\\src\\a.ts" });
  });

  it.each([
    ["can be changed again", fileOf("a.ts", { version: "v2", stamp: "s2" })],
    ["was deleted", null],
  ])("gives the keyboard to the code when it %s", async (_, next) => {
    api.read.mockResolvedValue(fileOf("a.ts", { readOnly: "noPermission" }));
    await show("a.ts");
    const button = screen.getByRole("button", { name: "Open in my editor" });
    act(() => button.focus());
    await act(async () => store().noteOutside(store().tabs[0]!.id, next));
    expect(button).not.toBeInTheDocument();
    expect(view().contentDOM).toHaveFocus();
  });

  it("can be read and gets the keyboard, but no text", async () => {
    api.read.mockResolvedValue(fileOf("a.ts", { readOnly: "noPermission" }));
    await show("a.ts");
    expect(view().state.readOnly).toBe(true);
    expect(view().contentDOM).toHaveAttribute("contenteditable", "false");
    act(() => focusCode());
    expect(view().contentDOM).toHaveFocus();
    saveKeys();
    expect(api.write).not.toHaveBeenCalled();

    // The next tab can be changed again.
    api.read.mockResolvedValue(fileOf("b.ts"));
    await open("b.ts");
    expect(view().state.readOnly).toBe(false);
    expect(view().contentDOM).toHaveAttribute("contenteditable", "true");
  });

  it("has no code when there is no text to show", async () => {
    api.read.mockResolvedValue(
      fileOf("a.png", { text: "", readOnly: "notText" }),
    );
    await show("a.png");
    expect(document.querySelector(".cm-editor")).toBeNull();
  });
});

describe("saving", () => {
  it("writes the text with the keys, and says nothing", async () => {
    api.write.mockResolvedValue(saved);
    await show("a.ts");
    type("x");
    saveKeys();
    await waitFor(() => expect(tab("a.ts")).toBeInTheDocument());
    expect(api.write).toHaveBeenCalledExactlyOnceWith(
      shop,
      "a.ts",
      expect.objectContaining({ text: "text of a.ts\nx", version: "v1" }),
    );
    expect(toastError).not.toHaveBeenCalled();
  });

  it.each([
    [
      "changed",
      { kind: "changed", file: fileOf("a.ts", { version: "v9" }) },
      /changed outside.*Nothing was written/,
    ],
    ["deleted", { kind: "deleted" }, /deleted outside.*Nothing was written/],
  ] as [string, Written, RegExp][])(
    "says that the file was %s, and keeps the text",
    async (_, written, description) => {
      api.write.mockResolvedValue(written);
      await show("a.ts");
      type("x");
      saveKeys();
      await waitFor(() => expect(toastError).toHaveBeenCalledOnce());
      expect(toastError).toHaveBeenCalledWith(
        "a.ts was not saved",
        expect.objectContaining({
          description: expect.stringMatching(description),
        }),
      );
      expect(shownText()).toBe("text of a.ts\nx");
      expect(tab("a.ts, not saved")).toBeInTheDocument();
    },
  );

  it("says in the language of the user that the folder is gone", async () => {
    await i18n.changeLanguage("tr");
    try {
      api.write.mockRejectedValue({
        code: "FILE_DENIED",
        message: "not a folder of the project: /shop",
      });
      await show("a.ts");
      type("x");
      saveKeys();
      await waitFor(() => expect(toastError).toHaveBeenCalledOnce());
      expect(toastError).toHaveBeenCalledWith(
        "a.ts kaydedilmedi",
        expect.objectContaining({
          description:
            "Bu dosyanın klasörü artık yok ya da projeye ait değil. Hiçbir şey yazılmadı; metniniz burada duruyor.",
        }),
      );
      expect(shownText()).toBe("text of a.ts\nx");
    } finally {
      await i18n.changeLanguage("en");
    }
  });

  it("says what went wrong, also after a file that was changed outside", async () => {
    const file = fileOf("a.ts", { text: "theirs", version: "v9" });
    api.write.mockResolvedValueOnce({ kind: "deleted" });
    api.write.mockRejectedValueOnce(new Error("disk full"));
    api.write.mockResolvedValueOnce({ kind: "changed", file });
    await show("a.ts");
    type("x");
    const descriptions = () =>
      vi
        .mocked(toast.error)
        .mock.calls.map(([, options]) => options?.description);
    for (const count of [1, 2, 3]) {
      saveKeys();
      if (count > 1) {
        await userEvent.click(
          screen.getByRole("button", { name: "Create again" }),
        );
      }
      await waitFor(() => expect(toastError).toHaveBeenCalledTimes(count));
    }
    expect(descriptions()).toEqual([
      expect.stringMatching(/deleted outside/),
      "disk full",
      expect.stringMatching(/changed outside/),
    ]);
  });

  const find = { key: "f", code: "KeyF", ctrlKey: true };
  const goToLine = { key: "g", code: "KeyG", ctrlKey: true, altKey: true };
  it.each([
    ["searches the text", find, "Find"],
    ["replaces in it", find, "Replace with"],
    ["goes to a line", goToLine, /Go to line/],
  ])("also works from the field that %s", async (_, key, name) => {
    api.write.mockResolvedValue(saved);
    await show("a.ts");
    type("x");
    fireEvent.keyDown(view().contentDOM, key);
    const field = screen.getByRole("textbox", { name });
    act(() => field.focus());
    const save = { key: "s", code: "KeyS", ctrlKey: true };
    expect(fireEvent.keyDown(field, save)).toBe(false);
    await waitFor(() => expect(tab("a.ts")).toBeInTheDocument());
    expect(api.write).toHaveBeenCalledOnce();
    expect(field).toHaveFocus();
  });

  it("says nothing when more was typed meanwhile", async () => {
    const writing = deferred<Written>();
    api.write.mockReturnValue(writing.promise);
    await show("a.ts");
    type("x");
    saveKeys();
    type("y");
    await act(async () => writing.resolve(saved));
    expect(tab("a.ts, not saved")).toBeInTheDocument();
    expect(toastError).not.toHaveBeenCalled();
  });
});

describe("the keyboard", () => {
  it("goes to a file as soon as it is shown", async () => {
    const reading = deferred<TextFile>();
    await show("a.ts");
    api.read.mockReturnValueOnce(reading.promise);
    screen.getByRole("button", { name: "elsewhere" }).focus();
    act(() => {
      void store().openFile(shop, "b.ts");
      focusCode();
    });
    // Not to the text of the other file, which is still there.
    expect(screen.getByRole("button", { name: "elsewhere" })).toHaveFocus();
    await act(async () => reading.resolve(fileOf("b.ts")));
    expect(shownText()).toBe("text of b.ts\n");
    expect(view().contentDOM).toHaveFocus();
  });

  it.each([
    ["once", (shown: ReactNode) => shown],
    ["twice", (shown: ReactNode) => <StrictMode>{shown}</StrictMode>],
  ])(
    "waits in the area, as soon as that is drawn %s, until there is code",
    async (_, wrap) => {
      const reading = deferred<TextFile>();
      api.read.mockReturnValueOnce(reading.promise);
      void store().openFile(shop, "a.ts");
      focusEditor();
      await act(async () => void render(wrap(area())));
      expect(screen.getByRole("region", { name: "Editor" })).toHaveFocus();
      await act(async () => reading.resolve(fileOf("a.ts")));
      expect(view().contentDOM).toHaveFocus();
    },
  );

  it("goes there too when React runs every effect twice", async () => {
    await open("a.ts");
    act(() => focusCode());
    render(<StrictMode>{area()}</StrictMode>);
    await waitFor(() => expect(view().contentDOM).toHaveFocus());
    type("mine");
    expect(stateOf(idOf("a.ts"))?.doc.toString()).toBe("text of a.ts\nmine");
    resizeTo(464);
    expect(store().covers).toBe(true);
  });

  it("goes from the search field to the code of the next tab", async () => {
    await show("a.ts", "b.ts");
    act(() => void openSearchPanel(view()));
    act(() => screen.getByRole("textbox", { name: "Find" }).focus());
    act(() => store().selectTab(idOf("a.ts")));
    expect(shownText()).toBe("text of a.ts\n");
    expect(view().contentDOM).toHaveFocus();
  });

  it("stays where the user has gone meanwhile", async () => {
    const reading = deferred<TextFile>();
    api.read.mockReturnValueOnce(reading.promise);
    render(area());
    act(() => {
      void store().openFile(shop, "a.ts");
      focusCode();
    });
    screen.getByRole("button", { name: "elsewhere" }).focus();
    await act(async () => reading.resolve(fileOf("a.ts")));
    expect(shownText()).toBe("text of a.ts\n");
    expect(screen.getByRole("button", { name: "elsewhere" })).toHaveFocus();
  });

  it("stays where it is when only the area is opened", async () => {
    await show("a.ts");
    expect(document.body).toHaveFocus();
  });
});

describe("the width", () => {
  const region = () => screen.getByRole("region", { name: "Editor" });
  const divider = () =>
    screen.getByRole("separator", { name: "Resize the editor" });
  // With the tree: `EditorArea.tree.test.tsx`.
  beforeEach(() => useEditorStore.setState({ wantsTree: false }));

  it("is half of the space at first", async () => {
    await show("a.ts");
    expect(region()).toHaveStyle({ width: "500px" });
    resizeTo(1200);
    expect(region()).toHaveStyle({ width: "600px" });
  });

  it("follows the pointer, and is saved when that is released", async () => {
    await show("a.ts");
    const pointer = { pointerId: 1, button: 0 };
    fireEvent.pointerDown(divider(), { ...pointer, clientX: 500 });
    fireEvent.pointerMove(divider(), { ...pointer, clientX: 450 });
    expect(region()).toHaveStyle({ width: "550px" });
    fireEvent.pointerMove(divider(), { ...pointer, clientX: 400 });
    expect(region()).toHaveStyle({ width: "600px" });
    expect(saveSetting).not.toHaveBeenCalled();
    fireEvent.pointerUp(divider(), pointer);
    expect(saveSetting).toHaveBeenCalledExactlyOnceWith("editor.share", 0.6);
    expect(region()).toHaveStyle({ width: "600px" });
    fireEvent.pointerMove(divider(), { ...pointer, clientX: 300 });
    expect(region()).toHaveStyle({ width: "600px" });
  });

  it("leaves room for the terminals and for the code", async () => {
    await show("a.ts");
    const pointer = { pointerId: 1, button: 0 };
    fireEvent.pointerDown(divider(), { ...pointer, clientX: 500 });
    fireEvent.pointerMove(divider(), { ...pointer, clientX: 10 });
    expect(region()).toHaveStyle({ width: "680px" });
    fireEvent.pointerMove(divider(), { ...pointer, clientX: 990 });
    expect(region()).toHaveStyle({ width: "360px" });
    fireEvent.pointerUp(divider(), pointer);
    expect(saveSetting).toHaveBeenCalledExactlyOnceWith("editor.share", 0.36);
  });

  it("is not saved for a click", async () => {
    await show("a.ts");
    fireEvent.pointerDown(divider(), { pointerId: 1, button: 0, clientX: 500 });
    fireEvent.pointerUp(divider(), { pointerId: 1 });
    expect(saveSetting).not.toHaveBeenCalled();
    expect(store().share).toBeNull();
  });

  it("follows the arrow keys", async () => {
    await show("a.ts");
    act(() => divider().focus());
    fireEvent.keyDown(divider(), { key: "ArrowLeft" });
    fireEvent.keyDown(divider(), { key: "ArrowLeft", repeat: true });
    expect(region()).toHaveStyle({ width: "516px" });
    expect(divider()).toHaveAttribute("aria-valuenow", "516");
    expect(saveSetting).not.toHaveBeenCalled();
    fireEvent.keyUp(divider(), { key: "ArrowLeft" });
    expect(saveSetting).toHaveBeenCalledExactlyOnceWith("editor.share", 0.516);
    fireEvent.keyDown(divider(), { key: "ArrowRight" });
    fireEvent.keyUp(divider(), { key: "ArrowRight" });
    expect(region()).toHaveStyle({ width: "508px" });
  });

  // Events can come faster than React draws. Inside one `act` it draws nothing.
  describe("between two drawings", () => {
    const pointer = { pointerId: 1, button: 0 };
    const press = (clientX: number) =>
      fireEvent.pointerDown(divider(), { ...pointer, clientX });
    const move = (clientX: number) =>
      fireEvent.pointerMove(divider(), { ...pointer, clientX });
    const release = () => fireEvent.pointerUp(divider(), pointer);

    it.each([
      ["the first step", []],
      ["the last of several steps", [480, 450]],
    ])("keeps %s before the pointer is released", async (_, before) => {
      await show("a.ts");
      press(500);
      before.forEach(move);
      act(() => {
        move(400);
        release();
      });
      expect(region()).toHaveStyle({ width: "600px" });
      expect(saveSetting).toHaveBeenCalledExactlyOnceWith("editor.share", 0.6);
    });

    it("saves no more than there is room for", async () => {
      await show("a.ts");
      press(500);
      act(() => {
        move(10);
        release();
      });
      expect(region()).toHaveStyle({ width: "680px" });
      expect(saveSetting).toHaveBeenCalledExactlyOnceWith("editor.share", 0.68);
    });

    it("begins the next dragging where the last one ended", async () => {
      await show("a.ts");
      act(() => {
        press(500);
        move(400);
        release();
        press(400);
        move(390);
        release();
      });
      expect(region()).toHaveStyle({ width: "610px" });
      expect(saveSetting).toHaveBeenLastCalledWith("editor.share", 0.61);
    });

    it.each([
      ["held down", false],
      ["pressed again and again", true],
    ])("counts every step of an arrow key that is %s", async (_, letsGo) => {
      await show("a.ts");
      act(() => {
        for (let step = 0; step < 3; step += 1) {
          fireEvent.keyDown(divider(), { key: "ArrowLeft" });
          if (letsGo) fireEvent.keyUp(divider(), { key: "ArrowLeft" });
        }
      });
      expect(region()).toHaveStyle({ width: "524px" });
      fireEvent.keyUp(divider(), { key: "ArrowLeft" });
      expect(saveSetting).toHaveBeenLastCalledWith("editor.share", 0.524);
    });
  });

  it("has no divider while it covers the terminals", async () => {
    await show("a.ts");
    const { dom } = view();
    resizeTo(464);
    expect(store().covers).toBe(true);
    expect(screen.queryByRole("separator")).toBeNull();
    resizeTo(1000);
    expect(store().covers).toBe(false);
    expect(region()).toHaveStyle({ width: "500px" });
    expect(view().dom).toBe(dom);
  });

  // The panel lies over its side of the window below 896 px, and stands there
  // from that on.
  it.each([
    [892, 540],
    [1000, 648],
  ])("ends at a side panel that holds work, at %d px", async (space, width) => {
    await show("a.ts");
    act(() => useUiStore.setState({ sidePanel: "git", panelHoldsWork: true }));
    resizeTo(space);
    expect(store().covers).toBe(true);
    expect(region()).toHaveClass("left-0");
    expect(region()).toHaveStyle({ width: `${width}px` });
    act(() => useUiStore.setState({ sidePanel: null, panelHoldsWork: false }));
    resizeTo(464);
    expect(store().covers).toBe(true);
    expect(region()).toHaveStyle({ width: "464px" });
  });

  it("does not change while the window has no size", async () => {
    await show("a.ts");
    resizeTo(0);
    expect(store()).toMatchObject({ isOpen: true, covers: false });
    expect(region()).toHaveStyle({ width: "500px" });
  });
});

describe("closing with a key", () => {
  const focus = vi.fn();
  const region = () => screen.getByRole("region", { name: "Editor" });

  beforeEach(() => {
    useUiStore.setState({ previewed: "t" });
    stubTerminal("t", focus);
    focus.mockClear();
  });
  afterEach(() => {
    expect(focus).toHaveBeenCalledTimes(store().isOpen ? 0 : 1);
    resetDefaultTerminalRuntimeRegistryForTests();
  });

  it("closes one tab for one Delete, and keeps the keyboard in the area", async () => {
    await show("a.ts", "b.ts");
    act(() => tab("b.ts").focus());
    await userEvent.keyboard("{Delete}");
    expect(tab("a.ts")).toHaveFocus();
    fireEvent.keyDown(tab("a.ts"), held("Delete"));
    expect(names()).toEqual(["a.ts"]);
    await userEvent.keyboard("{Delete}");
    expect(names()).toEqual([]);
    expect(region()).toHaveFocus();
  });

  it("keeps it there from the button of a tab as well", async () => {
    await show("a.ts", "b.ts", "c.ts");
    const press = async (name: string) => {
      act(() => screen.getByRole("button", { name }).focus());
      await userEvent.keyboard("{Enter}");
    };
    // One that is not shown.
    await press("Close a.ts");
    expect(names()).toEqual(["b.ts", "c.ts"]);
    expect(view().contentDOM).toHaveFocus();
    await press("Close c.ts");
    expect(shownText()).toBe("text of b.ts\n");
    expect(view().contentDOM).toHaveFocus();
    await press("Close b.ts");
    expect(names()).toEqual([]);
    expect(region()).toHaveFocus();
  });

  it("stays in the area when the next file has no code", async () => {
    api.read.mockImplementation(async (_, path) =>
      fileOf(path, path === "a.png" ? { text: "", readOnly: "notText" } : {}),
    );
    await show("a.png", "b.ts");
    act(() => screen.getByRole("button", { name: "Close b.ts" }).focus());
    await userEvent.keyboard("{Enter}");
    expect(region()).toHaveFocus();
  });

  it("does not answer a terminal with the key that closes the area", async () => {
    await show("a.ts");
    screen.getByRole("button", { name: "Close the editor" }).focus();
    await userEvent.keyboard("{Enter>}");
    expect(store().isOpen).toBe(false);
    expect(focus).toHaveBeenCalledOnce();
    expect(fireEvent.keyDown(document.body, held("Enter"))).toBe(false);
    await userEvent.keyboard("{/Enter}");
  });
});

describe("closing a tab with the mouse", () => {
  const close = (name: string) =>
    userEvent.click(screen.getByRole("button", { name }));

  it("keeps the keyboard in the area if it was there", async () => {
    await show("a.ts", "b.ts");
    act(() => focusCode());
    await close("Close a.ts");
    expect(view().contentDOM).toHaveFocus();
    await close("Close b.ts");
    expect(screen.getByRole("region", { name: "Editor" })).toHaveFocus();
  });

  it("keeps it there also when nobody has it any more", async () => {
    await show("a.ts");
    act(() => focusCode());
    act(() => view().contentDOM.blur());
    await close("Close a.ts");
    expect(screen.getByRole("region", { name: "Editor" })).toHaveFocus();
  });

  it("leaves it where it was otherwise", async () => {
    await show("a.ts");
    const elsewhere = screen.getByRole("button", { name: "elsewhere" });
    elsewhere.focus();
    await close("Close a.ts");
    expect(names()).toEqual([]);
    expect(elsewhere).toHaveFocus();
  });
});

describe("a click", () => {
  const elsewhere = () => screen.getByRole("button", { name: "elsewhere" });
  /** Gives whether the browser moves the keyboard, each in its own way. */
  const click = (target: Element) => {
    const moves = fireEvent.mouseDown(target);
    fireEvent.click(target, { detail: 1 });
    return moves;
  };

  it("on a tab gives the keyboard to its code, or to the area", async () => {
    api.read.mockImplementation(async (_, path) =>
      fileOf(path, path === "a.png" ? { text: "", readOnly: "notText" } : {}),
    );
    await show("a.png", "a.ts", "b.ts");
    for (const name of ["a.ts", "b.ts", "b.ts"]) {
      elsewhere().focus();
      expect(click(tab(name))).toBe(false);
      await waitFor(() => expect(view().contentDOM).toHaveFocus());
      expect(shownText()).toBe(`text of ${name}\n`);
    }
    expect(click(tab("a.png"))).toBe(false);
    expect(screen.getByRole("region", { name: "Editor" })).toHaveFocus();
  });

  it("on a tab that is still loading gives it to the area until then", async () => {
    await show("a.ts");
    const reading = deferred<TextFile>();
    api.read.mockReturnValueOnce(reading.promise);
    act(() => void store().openFile(shop, "b.ts"));
    elsewhere().focus();
    click(tab("b.ts"));
    expect(screen.getByRole("region", { name: "Editor" })).toHaveFocus();
    await act(async () => reading.resolve(fileOf("b.ts")));
    expect(view().contentDOM).toHaveFocus();
  });

  it("on a button of the find panel leaves it where the user writes", async () => {
    api.read.mockResolvedValue(fileOf("a.ts", { text: "one two one\n" }));
    await show("a.ts");
    act(() => void openSearchPanel(view()));
    const field = screen.getByRole("textbox", { name: "Find" });
    fireEvent.change(field, { target: { value: "one" } });
    const next = screen.getByRole("button", { name: "Next" });
    const matchCase = screen.getByRole("checkbox", { name: "Match case" });
    const { contentDOM } = view();

    for (const place of [contentDOM, field]) {
      for (const isLost of [false, true]) {
        act(() => place.focus());
        if (isLost) act(() => place.blur());
        const { to } = view().state.selection.main;
        expect(click(next)).toBe(false);
        expect(view().state.selection.main.to).not.toBe(to);
        expect(place).toHaveFocus();
        const isChecked = (matchCase as HTMLInputElement).checked;
        expect(click(matchCase.parentElement!)).toBe(false);
        expect(matchCase).toHaveProperty("checked", !isChecked);
        expect(place).toHaveFocus();
      }
    }
    // From somewhere else it comes to the code.
    elsewhere().focus();
    click(next);
    expect(contentDOM).toHaveFocus();
    // The fields get it as anywhere.
    expect(fireEvent.mouseDown(field)).toBe(true);

    act(() => field.focus());
    const panel = field.closest<HTMLElement>(".cm-panel")!;
    click(within(panel).getByRole("button", { name: "Close" }));
    expect(contentDOM).toHaveFocus();
  });

  it("into the field for a line goes there", async () => {
    await show("a.ts");
    act(() => void gotoLine(view()));
    const field = screen.getByRole("textbox", { name: /Go to line/ });
    expect(fireEvent.mouseDown(field)).toBe(true);
  });
});

describe("a key that is held down", () => {
  const press = (target: Element, key = "Enter") =>
    fireEvent.keyDown(target, { key, code: key });
  const repeat = (target: Element, key = "Enter") =>
    fireEvent.keyDown(target, held(key));

  it("repeats where it was pressed", async () => {
    await show("a.ts");
    act(() => focusCode());
    press(view().contentDOM);
    repeat(view().contentDOM);
    repeat(view().contentDOM);
    expect(shownText()).toBe("\n\n\ntext of a.ts\n");
  });

  it("does nothing in the code that got the keyboard meanwhile", async () => {
    await show("a.ts", "b.ts");
    act(() => tab("a.ts").focus());
    await userEvent.keyboard("{Enter>}");
    const { contentDOM } = view();
    expect(contentDOM).toHaveFocus();
    expect(repeat(contentDOM)).toBe(false);
    expect(repeat(contentDOM, "Delete")).toBe(false);
    expect(shownText()).toBe("text of a.ts\n");
    // Let go, and pressed again.
    await userEvent.keyboard("{/Enter}");
    press(contentDOM);
    repeat(contentDOM);
    expect(shownText()).toBe("\n\ntext of a.ts\n");
  });

  it("does nothing either after it went to a line", async () => {
    api.read.mockResolvedValue(fileOf("a.ts", { text: "one\ntwo\n" }));
    await show("a.ts");
    act(() => focusCode());
    press(view().contentDOM);
    act(() => void undo(view()));
    act(() => void gotoLine(view()));
    const field = screen.getByRole("textbox", { name: /Go to line/ });
    act(() => field.focus());
    fireEvent.change(field, { target: { value: "2" } });
    // CodeMirror asks for the number of the key here.
    fireEvent.keyDown(field, { key: "Enter", code: "Enter", keyCode: 13 });
    expect(view().contentDOM).toHaveFocus();
    repeat(view().contentDOM);
    expect(shownText()).toBe("one\ntwo\n");
  });
});

it("closes with its button, and keeps the tabs", async () => {
  await show("a.ts");
  await userEvent.click(
    screen.getByRole("button", { name: "Close the editor" }),
  );
  expect(store().isOpen).toBe(false);
  expect(store().tabs).toHaveLength(1);
});
