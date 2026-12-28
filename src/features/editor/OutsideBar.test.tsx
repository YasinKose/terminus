import { isolateHistory, redo, undo } from "@codemirror/commands";
import { getChunks, getOriginalDoc } from "@codemirror/merge";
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
import { toast } from "sonner";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/components/ui/tooltip";
import { useProjectStore } from "@/features/projects/projectStore";
import { useUiStore } from "@/features/ui/uiStore";
import type { EditorApi, EditorPlace, TextFile } from "@/lib/tauri/editor";
import { tauriSettingsApi } from "@/lib/tauri/settings";
import { stubWorkspaceWidth } from "@/test/workspaceWidth";
import { EditorArea } from "./EditorArea";
import { scrollOf } from "./documents";
import { resetEditorForTests, tabOf, useEditorStore } from "./editorStore";

const shop: EditorPlace = { projectId: "shop", root: "/shop" };
const between = Array.from({ length: 12 }, (_, at) => `line ${at}\n`).join("");
const TEXT = `first\n${between}last\n`;
const MINE = `my first\n${between}my last\n`;
const THEIRS = `their first\n${between}their last\n`;

const fileOf = (more: Partial<TextFile> = {}): TextFile => ({
  path: "a.ts",
  text: TEXT,
  version: "v1",
  stamp: "s1",
  lineEnding: "lf",
  hasBom: false,
  byteSize: 10,
  readOnly: null,
  ...more,
});
const theirs = (
  number: number,
  text = THEIRS,
  more: Partial<TextFile> = {},
): TextFile =>
  fileOf({ text, version: `v${number}`, stamp: `s${number}`, ...more });

const api = {
  list: vi.fn<EditorApi["list"]>(),
  read: vi.fn<EditorApi["read"]>(),
  write: vi.fn<EditorApi["write"]>(),
  look: vi.fn<EditorApi["look"]>(),
};
let toastError: ReturnType<typeof vi.spyOn>;
let id: string;

const store = () => useEditorStore.getState();
const tab = () => tabOf(id)!;
const bar = () => screen.queryByRole("status");
const button = (name: string) => screen.getByRole("button", { name });
const barButtons = () =>
  within(bar()!)
    .queryAllByRole("button")
    .map(({ textContent }) => textContent);
const takes = () =>
  screen.queryAllByRole("button", { name: "Take this change" });
const dialog = () => screen.queryByRole("alertdialog");

function view(): EditorView {
  const code = document.querySelector<HTMLElement>("[data-editor-code]");
  const found = code && EditorView.findFromDOM(code);
  if (!found) throw new Error("no code is shown");
  return found;
}
const text = () => view().state.doc.toString();
const write = (next: string) =>
  act(() =>
    view().dispatch({
      changes: { from: 0, to: view().state.doc.length, insert: next },
      userEvent: "input.type",
    }),
  );
const note = (file: TextFile | null, tabId = id) =>
  act(() => store().noteOutside(tabId, file));
const saveKeys = () =>
  act(async () => {
    fireEvent.keyDown(view().contentDOM, {
      key: "s",
      code: "KeyS",
      ctrlKey: true,
    });
  });
/** With the key, or with the menu of macOS. */
const undoBy = {
  key: () =>
    fireEvent.keyDown(view().contentDOM, { key: "z", code: "KeyZ", ctrlKey: true }),
  menu: () => fireFromMenu("historyUndo"),
};
/** Also what goes back through the places of the cursor: it changes the text. */
const undoInAllWays = () => {
  undoBy.key();
  undoBy.menu();
  for (let times = 0; times < 5; times += 1) {
    const key = { key: "u", code: "KeyU", ctrlKey: true };
    fireEvent.keyDown(view().contentDOM, key);
  }
};
const redoBy = {
  key: () =>
    fireEvent.keyDown(view().contentDOM, { key: "y", code: "KeyY", ctrlKey: true }),
  menu: () => fireFromMenu("historyRedo"),
};
/** Gives whether the web view may go on with it. */
function fireFromMenu(inputType: string, at = view().contentDOM): boolean {
  const init = { inputType, bubbles: true, cancelable: true };
  return fireEvent(at, new InputEvent("beforeinput", init));
}
const oneFrame = () =>
  act(() => new Promise<void>((done) => requestAnimationFrame(() => done())));
const isCodeFocused = () => document.activeElement === view().contentDOM;

const area = () => (
  <TooltipProvider>
    <main id="workspace-main">
      <button type="button">elsewhere</button>
      <EditorArea projectId="shop" sessionId={null} />
    </main>
  </TooltipProvider>
);

async function show(mine: string | null = MINE): Promise<void> {
  await act(() => store().openFile(shop, "a.ts"));
  id = store().tabs.at(-1)!.id;
  render(area());
  if (mine !== null) write(mine);
}

beforeEach(() => {
  resetEditorForTests();
  for (const mock of Object.values(api)) mock.mockReset();
  api.read.mockImplementation(async (_, path) => fileOf({ path }));
  api.look.mockImplementation(async (_, files) => files);
  store().setApi(api);
  useUiStore.setState({ sidePanel: null, gitPanelOpen: false, previewed: null });
  useProjectStore.setState({ activeProjectId: "shop" });
  stubWorkspaceWidth(1000);
  vi.spyOn(tauriSettingsApi, "saveSetting").mockResolvedValue(undefined);
  toastError = vi.spyOn(toast, "error").mockReturnValue("");
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("a file without own changes", () => {
  it("shows the new text, and moves neither the cursor nor the keyboard", async () => {
    await show(null);
    act(() => {
      view().focus();
      view().dispatch({ selection: { anchor: TEXT.indexOf("line 5") + 2 } });
    });
    note(theirs(2, `new\n${THEIRS}more\n`));
    expect(bar()).toBeNull();
    expect(text()).toBe(`new\n${THEIRS}more\n`);
    expect(text().slice(view().state.selection.main.head)).toMatch(/^ne 5\n/);
    expect(isCodeFocused()).toBe(true);
    act(() => void undo(view()));
    expect(text()).toBe(`new\n${THEIRS}more\n`);

    act(() => button("elsewhere").focus());
    note(theirs(3));
    expect(button("elsewhere")).toHaveFocus();
    expect(api.write).not.toHaveBeenCalled();
  });

  it("keeps the keyboard in the area when it has no code any more", async () => {
    await show(null);
    act(() => view().focus());
    note(theirs(2, "", { readOnly: "notText" }));
    expect(document.querySelector(".cm-editor")).toBeNull();
    expect(screen.getByText(/not a UTF-8 text file/)).toBeVisible();
    await waitFor(() =>
      expect(screen.getByRole("region", { name: "Editor" })).toHaveFocus(),
    );
  });
});

describe("a tab that is left before it was drawn", () => {
  it("still gets all that comes from outside", async () => {
    const long = Array.from({ length: 200 }, (_, at) => `line ${at}\n`).join("");
    api.read.mockImplementation(async (_, path) => fileOf({ path, text: long }));
    await show(null);
    await oneFrame();
    view().scrollDOM.scrollTop = 1_000;
    fireEvent.scroll(view().scrollDOM);
    await oneFrame();
    await act(() => store().openFile(shop, "b.ts"));
    const other = store().tabs.at(-1)!.id;
    const { from } = scrollOf(id)!.value.range;
    expect(from).toBeGreaterThan(100);

    act(() => store().selectTab(id));
    note(theirs(2, "short\n"));
    act(() => store().selectTab(other));
    note(theirs(3, "shorter\n"));

    expect(tab()).toMatchObject({ accepted: "v3", stamp: "s3", isDirty: false });
    act(() => store().selectTab(id));
    expect(text()).toBe("shorter\n");
    expect(bar()).toBeNull();
  });

  it("changes nothing of a file when its text cannot be changed", async () => {
    await show(null);
    const before = tab();
    vi.spyOn(view(), "dispatch").mockImplementationOnce(() => {
      throw new Error("not now");
    });
    expect(() => store().noteOutside(id, theirs(2))).toThrow("not now");
    expect(tab()).toEqual(before);
    expect(text()).toBe(TEXT);
    // So the next look finds it once more.
    note(theirs(2));
    expect(tab()).toMatchObject({ accepted: "v2", stamp: "s2", isDirty: false });
    expect(text()).toBe(THEIRS);
  });
});

describe("the bar", () => {
  it("asks about a change from outside, and touches nothing", async () => {
    await show();
    note(theirs(2));
    expect(bar()).toHaveTextContent(/changed outside/);
    expect(bar()).not.toHaveTextContent(/claude/i);
    expect(barButtons()).toEqual([
      "Show difference",
      "Take the other version",
      "Keep mine",
    ]);
    expect(text()).toBe(MINE);
    expect(view().state.readOnly).toBe(false);
    note(fileOf({ stamp: "s3" }));
    expect(bar()).toBeNull();
    expect(text()).toBe(MINE);
  });

  it("takes the other version, which can be undone", async () => {
    await show();
    note(theirs(2));
    await userEvent.click(button("Take the other version"));
    expect(bar()).toBeNull();
    expect(text()).toBe(THEIRS);
    expect(isCodeFocused()).toBe(true);
    expect(screen.getByRole("tab", { name: "a.ts" })).toBeVisible();
    act(() => void undo(view()));
    expect(text()).toBe(MINE);
    expect(screen.getByRole("tab", { name: "a.ts, not saved" })).toBeVisible();
    expect(api.write).not.toHaveBeenCalled();
  });

  it("keeps the own version, until the next change", async () => {
    await show();
    note(theirs(2));
    await userEvent.click(button("Keep mine"));
    expect(bar()).toBeNull();
    expect(text()).toBe(MINE);
    expect(isCodeFocused()).toBe(true);
    note(theirs(3, "newer\n"));
    expect(bar()).toBeVisible();
    await userEvent.click(button("Keep mine"));
    expect(api.write).not.toHaveBeenCalled();

    api.write.mockResolvedValue({ kind: "saved", version: "v4", stamp: "s4" });
    await saveKeys();
    expect(api.write).toHaveBeenCalledExactlyOnceWith(
      shop,
      "a.ts",
      expect.objectContaining({ text: MINE, version: "v3" }),
    );
  });

  describe("when another version comes while a button is held down", () => {
    const presses: [string, (at: HTMLElement) => void, (at: HTMLElement) => void][] =
      [
        [
          "with the pointer",
          (at) => fireEvent.pointerDown(at),
          (at) => {
            fireEvent.pointerUp(at);
            fireEvent.click(at);
          },
        ],
        [
          "with a key",
          (at) => fireEvent.keyDown(at, { key: " ", code: "Space" }),
          (at) => {
            fireEvent.keyUp(at, { key: " ", code: "Space" });
            fireEvent.click(at);
          },
        ],
      ];
    const choices = ["Keep mine", "Take the other version"];

    it.each(
      presses.flatMap(([how, down, up]) =>
        choices.map((name) => [name, how, down, up] as const),
      ),
    )("decides nothing: %s, %s", async (name, _, down, up) => {
      await show();
      note(theirs(2));
      const pressed = button(name);
      down(pressed);
      note(theirs(3, "newer\n"));
      // The same one, or no click would ever arrive while an agent writes often.
      expect(button(name)).toBe(pressed);
      up(pressed);
      expect(text()).toBe(MINE);
      expect(tab()).toMatchObject({
        accepted: "v1",
        outside: { kind: "changed", version: "v3" },
      });
      expect(bar()).toBeVisible();

      down(pressed);
      up(pressed);
      expect(bar()).toBeNull();
      expect(tab()).toMatchObject({ accepted: "v3", outside: null });
    });

    it("decides nothing about one that is too large, either", async () => {
      await show();
      const tooLarge = { version: null, readOnly: "tooLarge" } as const;
      note(theirs(2, "", tooLarge));
      const take = button("Take the other version");
      fireEvent.pointerDown(take);
      note(theirs(3, "", tooLarge));
      fireEvent.click(take);
      expect(text()).toBe(MINE);
      expect(bar()).toBeVisible();
    });

    it("decides nothing for another tab", async () => {
      await act(() => store().openFile(shop, "b.ts"));
      const other = store().tabs[0]!.id;
      await show();
      act(() => store().selectTab(other));
      write("own b");
      note(theirs(2), other);
      act(() => store().selectTab(id));
      note(theirs(2));
      const keep = button("Keep mine");
      fireEvent.pointerDown(keep);
      act(() => store().selectTab(other));
      fireEvent.click(button("Keep mine"));
      expect(tabOf(other)!.outside).not.toBeNull();
      expect(tab().outside).not.toBeNull();
    });

    it("shows the newest difference, which decides nothing", async () => {
      await show();
      note(theirs(2));
      const pressed = button("Show difference");
      fireEvent.pointerDown(pressed);
      note(theirs(3, "newer\n"));
      fireEvent.click(pressed);
      expect(getOriginalDoc(view().state).toString()).toBe("newer\n");
    });

    it("counts in the difference for what that shows", async () => {
      await show();
      note(theirs(2));
      await userEvent.click(button("Show difference"));
      const take = button("Take the other version");
      fireEvent.pointerDown(take);
      note(theirs(3, "newer\n"));
      fireEvent.click(take);
      expect(text()).toBe(THEIRS);
      expect(tab()).toMatchObject({
        accepted: "v2",
        outside: { kind: "changed", version: "v3" },
      });
      expect(bar()).toBeVisible();
    });

    it("does not go on by itself with a key that stays down", async () => {
      await show();
      note(theirs(2, THEIRS));
      const keep = button("Keep mine");
      act(() => keep.focus());
      const enter = { key: "Enter", code: "Enter" };
      fireEvent.keyDown(keep, enter);
      note(theirs(3, "newer\n"));
      // A browser clicks once more for each of them.
      expect(fireEvent.keyDown(keep, { ...enter, repeat: true })).toBe(false);
    });
  });

  it.each([
    ["undecided", () => undefined, /^Choose first which version/],
    [
      "the difference",
      () => userEvent.click(button("Show difference")),
      /“Done” or “Take the other version”.*nothing was written/,
    ],
  ])("lets no Save through while it is open: %s", async (_, prepare, reason) => {
    await show();
    note(theirs(2));
    await prepare();
    await saveKeys();
    await saveKeys();
    expect(api.write).not.toHaveBeenCalled();
    expect(toastError).toHaveBeenLastCalledWith(
      "a.ts was not saved",
      expect.objectContaining({
        description: expect.stringMatching(reason),
      }),
    );
  });

  it("gives the keyboard to the code when it goes by itself", async () => {
    await show();
    note(theirs(2));
    act(() => button("Keep mine").focus());
    note(fileOf({ stamp: "s3" }));
    await waitFor(() => expect(isCodeFocused()).toBe(true));
  });

  it.each([
    ["tooLarge", /too large to show/],
    ["notText", /no longer a text file/],
  ] as const)(
    "leaves the own text readable when the file is %s",
    async (readOnly, reason) => {
      await show();
      note(theirs(2, "", { readOnly, version: null }));
      expect(bar()).toHaveTextContent(reason);
      expect(barButtons()).toEqual(["Take the other version"]);
      expect(text()).toBe(MINE);
      expect(view().state.readOnly).toBe(true);
      expect(view().contentDOM).toHaveAttribute("contenteditable", "false");
      expect(view().contentDOM).toHaveAttribute("tabindex", "0");
      expect(document.querySelector("footer")).toHaveTextContent("Read only");

      await userEvent.click(button("Take the other version"));
      expect(text()).toBe("");
      expect(bar()).toBeNull();
      expect(button("Open in my editor")).toBeVisible();
      // Where the user can undo it.
      expect(isCodeFocused()).toBe(true);
    },
  );

  const reasons = [
    ["noPermission", THEIRS, /no permission to change/],
    ["mixedLineEndings", THEIRS, /mixes different line endings/],
    ["tooLarge", "", /larger than 2 MiB/],
    ["notText", "", /not a UTF-8 text file/],
  ] as const;
  it.each(
    reasons.flatMap((row) => [
      [...row, "key"] as const,
      [...row, "menu"] as const,
    ]),
  )(
    "gives the own text back also when nobody may write the other: %s, %j, %s, by %s",
    async (readOnly, other, reason, by) => {
      await show();
      note(theirs(2, other, { readOnly }));
      await userEvent.click(button("Take the other version"));
      expect(text()).toBe(other);

      undoBy[by]();
      expect(text()).toBe(MINE);
      expect(screen.getByRole("tab", { name: "a.ts, not saved" })).toBeVisible();
      expect(screen.getByText(reason)).toBeVisible();
      expect(bar()).toBeNull();
      await saveKeys();
      expect(api.write).not.toHaveBeenCalled();
      expect(toastError).toHaveBeenCalledExactlyOnceWith(
        "a.ts was not saved",
        expect.objectContaining({ description: expect.stringMatching(reason) }),
      );

      redoBy[by]();
      expect(text()).toBe(other);
      expect(screen.getByRole("tab", { name: "a.ts" })).toBeVisible();
      // Nothing is lost, so there is nothing to say.
      await saveKeys();
      expect(toastError).toHaveBeenCalledOnce();
    },
  );

  it.each(reasons)(
    "lets the user undo, but change nothing: %s",
    async (readOnly, other) => {
      await show();
      note(theirs(2, other, { readOnly }));
      await userEvent.click(button("Take the other version"));
      await act(() => store().openFile(shop, "b.ts"));
      await act(async () => store().selectTab(id));
      undoBy.key();
      expect(text()).toBe(MINE);

      expect(view().state.readOnly).toBe(true);
      expect(view().contentDOM).toHaveAttribute("contenteditable", "false");
      const code = view().contentDOM;
      fireEvent.keyDown(code, { key: "Backspace", code: "Backspace" });
      fireEvent.keyDown(code, { key: "Enter", code: "Enter" });
      const clipboardData = { getData: () => "pasted" };
      fireEvent.paste(code, { clipboardData });
      expect(text()).toBe(MINE);
    },
  );

  it("gives the own text back also when others have written again", async () => {
    await show();
    note(theirs(2));
    await userEvent.click(button("Take the other version"));
    note(theirs(3, `x\n${between}y\n`));
    note(theirs(4, `x\n${between}y\nz\n`, { readOnly: "noPermission" }));
    undoBy.key();
    expect(text()).toBe(MINE);
    redoBy.key();
    expect(text()).toBe(`x\n${between}y\nz\n`);
  });

  it.each(["tooLarge", "notText"] as const)(
    "changes nothing while the user has not decided: %s",
    async (readOnly) => {
      await show();
      note(theirs(2, "", { readOnly }));
      undoInAllWays();
      expect(text()).toBe(MINE);
      expect(bar()).toBeVisible();
    },
  );

  it("changes nothing in a file that became read only after a save", async () => {
    await show();
    api.write.mockResolvedValue({ kind: "saved", version: "v2", stamp: "s2" });
    await saveKeys();
    expect(tab().isDirty).toBe(false);
    note(theirs(3, THEIRS, { readOnly: "noPermission" }));
    undoInAllWays();
    expect(text()).toBe(THEIRS);
    expect(tab().isDirty).toBe(false);

    note(theirs(4, "", { readOnly: "tooLarge", version: null }));
    expect(document.querySelector(".cm-editor")).toBeNull();
  });

  it("has nothing to undo in a file that was opened read only", async () => {
    api.read.mockResolvedValue(fileOf({ readOnly: "noPermission" }));
    await show(null);
    undoBy.key();
    undoBy.menu();
    redoBy.key();
    expect(text()).toBe(TEXT);
    expect(tab().isDirty).toBe(false);
  });

  it.each([
    ["noPermission", /no longer have permission/],
    ["mixedLineEndings", /mixes different line endings/],
  ] as const)(
    "does not offer to keep what cannot be saved: %s",
    async (readOnly, reason) => {
      await show();
      note(theirs(2, THEIRS, { readOnly }));
      expect(bar()).toHaveTextContent(reason);
      expect(barButtons()).toEqual([
        "Show difference",
        "Take the other version",
      ]);
    },
  );

  it("is marked on the tabs that are not shown", async () => {
    await show();
    await act(() => store().openFile(shop, "b.ts"));
    expect(screen.queryByRole("status")).toBeNull();
    note(theirs(2));
    const name = "a.ts, not saved, changed outside";
    expect(screen.getByRole("tab", { name })).toBeVisible();
    note(null);
    await userEvent.click(
      screen.getByRole("tab", { name: "a.ts, not saved, deleted outside" }),
    );
    expect(
      screen.getByRole("tab", { name: "a.ts, not saved" }),
    ).toHaveAttribute("aria-selected", "true");
  });
});

// What nobody stops, the web view does to the last typing on the page, wherever
// that was: a commit message would be gone.
describe("a draft in another field", () => {
  const draft = () => screen.getByRole("textbox", { name: "draft" });
  const keys = [
    { key: "z", code: "KeyZ" },
    { key: "y", code: "KeyY" },
    { key: "u", code: "KeyU" },
  ];
  const readOnlyCodes: [string, () => Promise<void>][] = [
    [
      "opened read only",
      async () => {
        api.read.mockResolvedValue(fileOf({ readOnly: "noPermission" }));
        await show(null);
      },
    ],
    [
      "undecided",
      async () => {
        await show();
        note(theirs(2, "", { readOnly: "tooLarge", version: null }));
      },
    ],
    [
      "with the way back used up",
      async () => {
        await show();
        note(theirs(2, THEIRS, { readOnly: "noPermission" }));
        await userEvent.click(button("Take the other version"));
        undoInAllWays();
      },
    ],
  ];
  beforeEach(() => {
    render(<textarea aria-label="draft" />);
  });

  it.each(readOnlyCodes)("stays at a key in code that is %s", async (_, open) => {
    await open();
    act(() => view().focus());
    const before = text();
    for (const key of keys) {
      const init = { ...key, ctrlKey: true };
      expect(fireEvent.keyDown(view().contentDOM, init)).toBe(false);
      if (key.key === "z") expect(text()).toBe(before);
    }
  });

  it.each(readOnlyCodes)("stays at the menu in code that is %s", async (_, open) => {
    await open();
    act(() => view().focus());
    // The web view tells the field in which the typing was, not the code.
    for (const at of [draft(), view().contentDOM]) {
      expect(fireFromMenu("historyUndo", at)).toBe(false);
      expect(fireFromMenu("historyRedo", at)).toBe(false);
    }
    expect(fireFromMenu("insertText", draft())).toBe(true);
  });

  it("does not keep the menu from giving the own text back", async () => {
    await show();
    note(theirs(2, THEIRS, { readOnly: "noPermission" }));
    await userEvent.click(button("Take the other version"));
    act(() => view().focus());
    expect(fireFromMenu("historyUndo", draft())).toBe(false);
    expect(text()).toBe(MINE);
    expect(fireFromMenu("historyRedo", draft())).toBe(false);
    expect(text()).toBe(THEIRS);
  });

  it("counts as one step when the web view undoes several fields at once", async () => {
    await show(`mine\n${TEXT}`);
    write(MINE);
    note(theirs(2, THEIRS, { readOnly: "noPermission" }));
    await userEvent.click(button("Take the other version"));
    act(() => view().focus());
    for (const at of [draft(), view().contentDOM, draft()]) {
      expect(fireFromMenu("historyUndo", at)).toBe(false);
    }
    expect(text()).toBe(MINE);
    vi.spyOn(performance, "now").mockReturnValue(performance.now() + 200);
    fireFromMenu("historyUndo", draft());
    expect(text()).not.toBe(MINE);
  });

  describe("beside code that can be changed", () => {
    it("stays at the menu, which undoes in the code", async () => {
      await show(null);
      for (const insert of ["one\n", "two\n"]) {
        act(() =>
          view().dispatch({
            changes: { from: 0, insert },
            annotations: isolateHistory.of("full"),
          }),
        );
      }
      act(() => view().focus());
      // One command can undo in several fields, with an event for each.
      for (const at of [draft(), view().contentDOM, draft()]) {
        expect(fireFromMenu("historyUndo", at)).toBe(false);
      }
      expect(text()).toBe(`one\n${TEXT}`);
      expect(fireFromMenu("historyRedo", draft())).toBe(false);
      expect(text()).toBe(`two\none\n${TEXT}`);
      expect(fireFromMenu("insertText", draft())).toBe(true);
    });

    it("stays also when there is nothing to undo in the code", async () => {
      await show(null);
      act(() => view().focus());
      for (const at of [draft(), view().contentDOM]) {
        expect(fireFromMenu("historyUndo", at)).toBe(false);
        expect(fireFromMenu("historyRedo", at)).toBe(false);
      }
      expect(text()).toBe(TEXT);
    });

    it("can be undone in its own field", async () => {
      await show();
      act(() => draft().focus());
      expect(fireFromMenu("historyUndo", draft())).toBe(true);
      expect(text()).toBe(MINE);
    });
  });

  it("can be undone in its own field", async () => {
    await show();
    note(theirs(2, THEIRS, { readOnly: "noPermission" }));
    await userEvent.click(button("Take the other version"));
    act(() => draft().focus());
    expect(fireFromMenu("historyUndo", draft())).toBe(true);
    expect(fireFromMenu("historyRedo", draft())).toBe(true);
    expect(text()).toBe(THEIRS);
  });

  it("is not guarded any more when the code is gone", async () => {
    api.read.mockResolvedValue(fileOf({ readOnly: "noPermission" }));
    await show(null);
    act(() => view().focus());
    act(() => store().dropTab(id));
    expect(fireFromMenu("historyUndo", draft())).toBe(true);
  });
});

describe("the difference", () => {
  const open = async () => {
    await show();
    note(theirs(2));
    await userEvent.click(button("Show difference"));
  };

  it("has the file beside the text of the user", async () => {
    await open();
    expect(getOriginalDoc(view().state).toString()).toBe(THEIRS);
    expect(text()).toBe(MINE);
    expect(isCodeFocused()).toBe(true);
    expect(bar()).toHaveTextContent(/In the file.*Your text/);
    expect(barButtons()).toEqual(["Take the other version", "Done"]);
    expect(takes()).toHaveLength(2);
    expect(
      screen.queryByRole("button", { name: /accept|reject/i }),
    ).toBeNull();
    // Three equal lines are left beside each change.
    expect(screen.getByText("6 unchanged lines")).toBeVisible();
  });

  it("takes one change, leaves the rest, and writes nothing", async () => {
    await open();
    await userEvent.click(takes()[1]!);
    expect(text()).toBe(`my first\n${between}their last\n`);
    expect(takes()).toHaveLength(1);
    expect(isCodeFocused()).toBe(true);
    act(() => void undo(view()));
    expect(text()).toBe(MINE);
    expect(takes()).toHaveLength(2);
    act(() => void redo(view()));
    expect(takes()).toHaveLength(1);

    await userEvent.click(button("Done"));
    expect(bar()).toBeNull();
    expect(takes()).toEqual([]);
    expect(getChunks(view().state)).toBeNull();
    expect(document.querySelector(".cm-merge-b")).toBeNull();
    expect(isCodeFocused()).toBe(true);
    expect(tab()).toMatchObject({ accepted: "v2", isDirty: true });
    expect(api.write).not.toHaveBeenCalled();
    // The way back is not longer than before.
    act(() => void undo(view()));
    expect(text()).toBe(MINE);
  });

  it("takes all of the version that it shows, which can be undone", async () => {
    await open();
    await userEvent.click(button("Take the other version"));
    expect(text()).toBe(THEIRS);
    expect(bar()).toBeNull();
    expect(getChunks(view().state)).toBeNull();
    expect(isCodeFocused()).toBe(true);
    expect(tab()).toMatchObject({ accepted: "v2", isDirty: false });
    undoBy.key();
    expect(text()).toBe(MINE);
    expect(api.write).not.toHaveBeenCalled();
  });

  it("takes a change with a key, too", async () => {
    await open();
    act(() => takes()[0]!.focus());
    await userEvent.keyboard("{Enter}");
    expect(text()).toBe(`their first\n${between}my last\n`);
    expect(isCodeFocused()).toBe(true);
  });

  it("keeps what it shows, and leaves the bar for a newer version", async () => {
    await open();
    note(theirs(3, "newer\n"));
    expect(getOriginalDoc(view().state).toString()).toBe(THEIRS);
    await userEvent.click(button("Done"));
    expect(barButtons()).toContain("Keep mine");
    expect(tab()).toMatchObject({ accepted: "v2", stamp: "s3" });
    await userEvent.click(button("Show difference"));
    expect(getOriginalDoc(view().state).toString()).toBe("newer\n");
  });

  it("takes nothing any more when the file has become too large", async () => {
    await show();
    note(theirs(2));
    await userEvent.click(button("Show difference"));
    expect(takes()).toHaveLength(2);
    note(theirs(3, "", { version: null, readOnly: "tooLarge" }));
    expect(getChunks(view().state)?.chunks).toHaveLength(2);
    expect(takes()).toHaveLength(0);
    expect(text()).toBe(MINE);
  });

  it("belongs to its tab", async () => {
    await open();
    await act(() => store().openFile(shop, "b.ts"));
    expect(getChunks(view().state)).toBeNull();
    expect(bar()).toBeNull();
    await userEvent.click(screen.getByRole("tab", { name: /^a\.ts/ }));
    expect(takes()).toHaveLength(2);
    await act(async () => store().selectTab(store().tabs[1]!.id));
    // Decided from somewhere else, while its tab is not on screen.
    act(() => store().closeDifference(id));
    await act(async () => store().selectTab(id));
    expect(getChunks(view().state)).toBeNull();
    expect(text()).toBe(MINE);
  });

  it("opens with a refused save", async () => {
    await show();
    api.write.mockResolvedValue({ kind: "changed", file: theirs(2) });
    await saveKeys();
    await waitFor(() => expect(takes()).toHaveLength(2));
    expect(toastError).toHaveBeenCalledExactlyOnceWith(
      "a.ts was not saved",
      expect.objectContaining({
        description: expect.stringMatching(/changed outside.*Nothing was/),
      }),
    );
    await saveKeys();
    expect(api.write).toHaveBeenCalledOnce();
  });
});

describe("a deleted file", () => {
  it("keeps its tab, and says how the file comes back", async () => {
    await show();
    note(null);
    expect(bar()).toHaveTextContent(/deleted outside.*save it to create/);
    expect(barButtons()).toEqual([]);
    expect(text()).toBe(MINE);
    expect(view().state.readOnly).toBe(false);
  });

  it("asks before it is created again", async () => {
    await show();
    note(null);
    await saveKeys();
    expect(dialog()).toHaveAccessibleName("Create a.ts again?");
    expect(api.write).not.toHaveBeenCalled();
    expect(button("Create again")).toHaveFocus();
    await userEvent.click(button("Cancel"));
    expect(dialog()).toBeNull();
    expect(bar()).toBeVisible();
    expect(api.write).not.toHaveBeenCalled();

    api.write.mockResolvedValue({ kind: "saved", version: "v5", stamp: "s5" });
    await saveKeys();
    await userEvent.keyboard("{Enter}");
    expect(api.write).toHaveBeenCalledExactlyOnceWith(
      shop,
      "a.ts",
      expect.objectContaining({ text: MINE, version: null }),
    );
    expect(dialog()).toBeNull();
    expect(bar()).toBeNull();
    expect(tab()).toMatchObject({ accepted: "v5", isDirty: false });
    expect(toastError).not.toHaveBeenCalled();
  });

  it.each([
    ["noPermission", THEIRS],
    ["tooLarge", ""],
  ] as const)(
    "can be created again from the text before one that was %s",
    async (readOnly, other) => {
      await show();
      note(theirs(2, other, { readOnly }));
      await userEvent.click(button("Take the other version"));
      undoBy.key();
      expect(view().state.readOnly).toBe(true);
      note(null);
      expect(bar()).toHaveTextContent(/deleted outside.*save it to create/);
      expect(view().state.readOnly).toBe(false);
      expect(document.querySelector("footer")).not.toHaveTextContent("Read only");

      api.write.mockResolvedValue({ kind: "saved", version: "v5", stamp: "s5" });
      await saveKeys();
      await userEvent.click(button("Create again"));
      expect(api.write).toHaveBeenCalledExactlyOnceWith(
        shop,
        "a.ts",
        expect.objectContaining({ text: MINE, version: null }),
      );
      expect(bar()).toBeNull();
      expect(view().state.readOnly).toBe(false);
    },
  );

  it("does not ask any more when it is there again", async () => {
    await show();
    note(null);
    await saveKeys();
    expect(dialog()).toBeVisible();
    note(theirs(2));
    expect(dialog()).toBeNull();
    // Not by itself, either.
    note(null);
    expect(dialog()).toBeNull();
  });
});

describe("the area", () => {
  it("looks for changes while it can be seen", async () => {
    await show(null);
    await waitFor(() => expect(api.look).toHaveBeenCalledOnce());
    api.look.mockImplementation(async (_, files) =>
      files.map(({ path }) => ({ path, stamp: "s2", version: "v2" })),
    );
    api.read.mockResolvedValue(theirs(2));
    act(() => void window.dispatchEvent(new Event("focus")));
    await waitFor(() => expect(text()).toBe(THEIRS));
  });

  it("does not look while a terminal is previewed over it", async () => {
    stubWorkspaceWidth(464);
    useUiStore.setState({ previewed: "main" });
    await show(null);
    await act(() => new Promise((done) => setTimeout(done, 20)));
    act(() => void window.dispatchEvent(new Event("focus")));
    await act(() => new Promise((done) => setTimeout(done, 20)));
    expect(api.look).not.toHaveBeenCalled();
    act(() => useUiStore.setState({ previewed: null }));
    await waitFor(() => expect(api.look).toHaveBeenCalled());
  });
});
