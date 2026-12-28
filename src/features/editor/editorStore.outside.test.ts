import { isolateHistory, redo, undo } from "@codemirror/commands";
import { Transaction } from "@codemirror/state";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { EditorApi, EditorPlace, TextFile } from "@/lib/tauri/editor";
import {
  differenceOf,
  outsideOf,
  replaceText,
  setState,
  stateOf,
} from "./documents";
import {
  hasUnsavedText,
  lastSeen,
  readOnlyReason,
  resetEditorForTests,
  tabOf,
  useEditorStore,
  type EditorTab,
} from "./editorStore";

const shop: EditorPlace = { projectId: "shop", root: "/shop" };
const TEXT = "one\ntwo\nthree\n";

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
/** What somebody else has written: the version with this number. */
const theirs = (
  number: number,
  text: string,
  more: Partial<TextFile> = {},
): TextFile =>
  fileOf({ text, version: `v${number}`, stamp: `s${number}`, ...more });
const tooLarge = (number: number) =>
  theirs(number, "", { version: null, readOnly: "tooLarge" });
const notText = (number: number) => theirs(number, "", { readOnly: "notText" });

const write = vi.fn<EditorApi["write"]>();
const read = vi.fn<EditorApi["read"]>();
const store = () => useEditorStore.getState();

let id: string;
const tab = (): EditorTab => {
  const found = tabOf(id);
  if (!found) throw new Error("the tab is gone");
  return found;
};
const text = () => stateOf(id)?.doc.toString();
/** What the view does after every change of the user. */
function note(state = stateOf(id)!): void {
  store().noteEdit(id, setState(id, state));
}
function type(next: string): void {
  const { doc } = stateOf(id)!;
  const { state } = stateOf(id)!.update({
    changes: { from: 0, to: doc.length, insert: next },
    annotations: [
      Transaction.userEvent.of("input.type"),
      isolateHistory.of("full"),
    ],
  });
  note(state);
}
const press = (key: typeof undo): boolean =>
  key({ state: stateOf(id)!, dispatch: ({ state }) => note(state) });

async function open(file = fileOf()): Promise<void> {
  read.mockResolvedValueOnce(file);
  await store().openFile(shop, "a.ts");
  id = store().tabs.at(-1)!.id;
}
async function openWithMine(mine = "one\nmine\nthree\n"): Promise<void> {
  await open();
  type(mine);
}
/** The version that the next Save would replace. */
async function nextSave() {
  write.mockResolvedValueOnce({ kind: "saved", version: "v99", stamp: "s99" });
  expect(await store().save(id)).toBe(true);
  return write.mock.lastCall![2];
}

beforeEach(() => {
  resetEditorForTests();
  vi.resetAllMocks();
  store().setApi({ read, write } as Partial<EditorApi> as EditorApi);
});

describe("a change of a file without own changes", () => {
  it("is taken at once, and cannot be undone", async () => {
    await open();
    const { state } = stateOf(id)!.update({ selection: { anchor: 5 } });
    note(state);
    const file = theirs(2, "zero\none\ntwo\nthree\nfour\n", {
      lineEnding: "crLf",
      hasBom: true,
      byteSize: 20,
    });
    store().noteOutside(id, file);

    expect(text()).toBe(file.text);
    expect(tab()).toMatchObject({
      file: { path: "a.ts", lineEnding: "crLf", hasBom: true, byteSize: 20 },
      accepted: "v2",
      stamp: "s2",
      isDirty: false,
      outside: null,
      difference: null,
    });
    expect(tab().file).not.toHaveProperty("text");
    expect(text()!.slice(stateOf(id)!.selection.main.head)).toMatch(/^wo\n/);
    expect(press(undo)).toBe(false);
    expect(write).not.toHaveBeenCalled();
    type("mine");
    expect(await nextSave()).toMatchObject({ version: "v2", hasBom: true });
  });

  it("asks the text itself whether there are any", async () => {
    await open();
    replaceText(id, "typed, and nobody noted it", true);
    store().noteOutside(id, theirs(2, "theirs"));
    expect(text()).toBe("typed, and nobody noted it");
    expect(tab()).toMatchObject({ outside: { kind: "changed" }, isDirty: true });
  });

  it.each([
    ["too large", tooLarge(2)],
    ["binary", notText(2)],
  ])("makes one that became %s read only, and back", async (_, file) => {
    await open();
    store().noteOutside(id, file);
    expect(tab()).toMatchObject({
      file: { readOnly: file.readOnly },
      accepted: file.version,
      stamp: "s2",
      isDirty: false,
      outside: null,
    });
    store().noteOutside(id, theirs(3, "text again"));
    expect(tab().file?.readOnly).toBeNull();
    expect(text()).toBe("text again");
  });
});

describe("a change of a file with own changes", () => {
  it("replaces nothing until the user has decided", async () => {
    await openWithMine();
    const file = theirs(2, "theirs");
    store().noteOutside(id, file);
    expect(text()).toBe("one\nmine\nthree\n");
    expect(outsideOf(id)).toBe(file);
    expect(tab()).toMatchObject({
      outside: { kind: "changed", version: "v2", readOnly: null },
      difference: null,
      accepted: "v1",
      stamp: "s2",
      isDirty: true,
    });
    expect(lastSeen(tab())).toEqual({
      path: "a.ts",
      stamp: "s2",
      version: "v2",
    });
  });

  it("is no question when it is the same change", async () => {
    await openWithMine();
    store().noteOutside(
      id,
      theirs(2, "one\nmine\nthree\n", { lineEnding: "crLf" }),
    );
    expect(tab()).toMatchObject({
      file: { lineEnding: "crLf" },
      accepted: "v2",
      isDirty: false,
      outside: null,
    });
    // The way back is still there.
    expect(press(undo)).toBe(true);
    expect(text()).toBe(TEXT);
    expect(tab().isDirty).toBe(true);
  });

  it("is over when the file is as before again", async () => {
    await openWithMine();
    store().noteOutside(id, theirs(2, "theirs"));
    store().noteOutside(id, fileOf({ stamp: "s3" }));
    expect(tab()).toMatchObject({
      outside: null,
      accepted: "v1",
      stamp: "s3",
      isDirty: true,
    });
    expect(outsideOf(id)).toBeNull();
    expect(await nextSave()).toMatchObject({ version: "v1" });
  });

  it("clears what a save has said before it", async () => {
    await openWithMine();
    write.mockRejectedValueOnce(new Error("disk full"));
    await store().save(id);
    expect(tab().problem).toBe("disk full");
    store().noteOutside(id, theirs(2, "theirs"));
    expect(tab().problem).toBeNull();
  });

  it.each([
    ["the bar", () => undefined],
    ["the difference", () => store().openDifference(id)],
  ])("is never written over while %s is undecided", async (_, prepare) => {
    await openWithMine();
    store().noteOutside(id, theirs(2, "theirs"));
    prepare();
    // Twice: out of habit.
    expect(await store().save(id)).toBe(false);
    expect(await store().save(id)).toBe(false);
    expect(write).not.toHaveBeenCalled();
    expect(text()).toBe("one\nmine\nthree\n");
  });

  it("is not there for a tab that is gone", async () => {
    await openWithMine();
    store().dropTab(id);
    store().noteOutside(id, theirs(2, "theirs"));
    for (const choice of [
      store().takeOther,
      store().keepMine,
      store().openDifference,
      store().closeDifference,
    ]) {
      choice(id);
    }
    expect(store().tabs).toEqual([]);
  });
});

describe("taking the other version", () => {
  it("shows the text of the file, and can be undone", async () => {
    await openWithMine();
    store().noteOutside(
      id,
      theirs(2, "zero\ntwo\nthree\n", { lineEnding: "crLf" }),
    );
    store().takeOther(id);
    expect(text()).toBe("zero\ntwo\nthree\n");
    expect(tab()).toMatchObject({
      accepted: "v2",
      stamp: "s2",
      isDirty: false,
      outside: null,
      difference: null,
    });
    expect(press(undo)).toBe(true);
    expect(text()).toBe("one\nmine\nthree\n");
    expect(tab().isDirty).toBe(true);
    expect(write).not.toHaveBeenCalled();
    expect(await nextSave()).toMatchObject({
      text: "one\nmine\nthree\n",
      version: "v2",
      lineEnding: "crLf",
    });
  });
});

describe("the way back after the other version was taken", () => {
  const MINE = "my first\nsecond\nmy last\n";

  it("is one undo, also when others write again after it", async () => {
    await openWithMine(MINE);
    store().noteOutside(id, theirs(2, "their first\nsecond\ntheir last\n"));
    store().takeOther(id);
    store().noteOutside(id, theirs(3, "x\nsecond\ny\n"));
    store().noteOutside(id, theirs(4, "x\nsecond\nthird\ny\n"));
    expect(tab()).toMatchObject({ accepted: "v4", isDirty: false, outside: null });

    press(undo);
    expect(text()).toBe(MINE);
    expect(tab().isDirty).toBe(true);
    press(redo);
    expect(text()).toBe("x\nsecond\nthird\ny\n");
    expect(tab().isDirty).toBe(false);
  });

  it("is one undo, also when a newer one was taken after it", async () => {
    await openWithMine(MINE);
    store().noteOutside(id, theirs(2, "theirs\n"));
    store().openDifference(id);
    store().noteOutside(id, theirs(3, "newer\n"));
    store().takeOther(id);
    store().takeOther(id);
    expect(text()).toBe("newer\n");
    expect(tab()).toMatchObject({ accepted: "v3", outside: null });
    press(undo);
    expect(text()).toBe(MINE);
  });

  it("is one undo, also when all was taken over by hand", async () => {
    await openWithMine(MINE);
    store().noteOutside(id, theirs(2, "theirs\n"));
    store().openDifference(id);
    type("theirs\n");
    store().closeDifference(id);
    store().noteOutside(id, theirs(3, "x\nsecond\ny\n"));
    press(undo);
    expect(text()).toBe(MINE);
    press(redo);
    expect(text()).toBe("x\nsecond\ny\n");
  });

  it("does not go through what the user has typed since", async () => {
    await openWithMine(MINE);
    store().noteOutside(id, theirs(2, "theirs\n"));
    store().takeOther(id);
    type("theirs\nand mine\n");
    press(undo);
    expect(text()).toBe("theirs\n");
    store().noteOutside(id, theirs(3, "newer\n"));
    press(undo);
    expect(text()).toBe(MINE);
  });

  it("stops at a taken text that the user has kept against a newer one", async () => {
    await openWithMine(MINE);
    store().noteOutside(id, theirs(2, "theirs\n"));
    store().openDifference(id);
    store().noteOutside(id, theirs(3, "newer\n"));
    store().takeOther(id);
    store().keepMine(id);
    expect(tab()).toMatchObject({ accepted: "v3", isDirty: true });
    store().noteOutside(id, theirs(4, "newest\n"));
    store().takeOther(id);
    store().noteOutside(id, theirs(5, "the last one\n"));
    press(undo);
    expect(text()).toBe("theirs\n");
    press(undo);
    expect(text()).toBe(MINE);
    press(redo);
    press(redo);
    expect(text()).toBe("the last one\n");
  });

  it("stops at a taken text that has come back with redo after a save", async () => {
    await openWithMine(MINE);
    store().noteOutside(id, theirs(2, "theirs\n"));
    store().takeOther(id);
    press(undo);
    write.mockResolvedValueOnce({ kind: "saved", version: "v3", stamp: "s3" });
    expect(await store().save(id)).toBe(true);
    press(redo);
    expect(tab().isDirty).toBe(true);
    store().noteOutside(id, theirs(4, "newest\n"));
    store().takeOther(id);
    press(undo);
    expect(text()).toBe("theirs\n");
    press(undo);
    expect(text()).toBe(MINE);
  });

  it("is exact for any texts and any number of changes", async () => {
    // The same each time.
    let seed = 11;
    const random = (below: number) => {
      seed = (seed * 48_271) % 2_147_483_647;
      return seed % below;
    };
    const words = ["one", "two", "my", "their", "", "}", "a longer line", "😀"];
    const line = () => `${words[random(words.length)]}\n`;
    const edited = (from: string) => {
      const lines = from.split(/(?<=\n)/);
      for (let edits = random(4); edits >= 0; edits -= 1) {
        const added = Array.from({ length: random(3) }, line);
        lines.splice(random(lines.length + 1), random(3), ...added);
      }
      return lines.join("");
    };
    const reasons = [null, null, "noPermission", "mixedLineEndings"] as const;
    let version = 1;
    const another = (from: string) => {
      version += 1;
      if (random(8) === 0) return random(2) ? tooLarge(version) : notText(version);
      const readOnly = reasons[random(reasons.length)]!;
      return theirs(version, edited(from), { readOnly });
    };
    const seen = { difference: 0, newer: 0, later: 0, noText: 0 };

    for (let round = 0; round < 1_500; round += 1) {
      resetEditorForTests();
      store().setApi({ read, write } as Partial<EditorApi> as EditorApi);
      const start = edited(TEXT);
      await open(fileOf({ text: start }));
      for (let edits = random(3); edits >= 0; edits -= 1) type(edited(text()!));
      const mine = `${text()}mine ${round}\n`;
      type(mine);

      const other = another(start);
      store().noteOutside(id, other);
      if (random(2)) store().openDifference(id);
      if (tab().difference) {
        seen.difference += 1;
        if (random(2)) {
          store().noteOutside(id, another(other.text));
          seen.newer += 1;
        }
      }
      store().takeOther(id);
      expect(text()).toBe(other.text);

      for (let changes = random(5); changes > 0; changes -= 1) {
        const later = random(6) ? another(text()!) : null;
        store().noteOutside(id, later);
        seen.later += 1;
        if (later) expect(text()).toBe(later.text);
        if (later?.text === "") seen.noText += 1;
      }
      const last = text()!;
      if (last === mine) continue;
      expect(press(undo)).toBe(true);
      expect(text()).toBe(mine);
      expect(press(redo)).toBe(true);
      expect(text()).toBe(last);
    }
    // It has tried what it is for.
    for (const count of Object.values(seen)) expect(count).toBeGreaterThan(100);
    expect(write).not.toHaveBeenCalled();
  });
});

describe("keeping the own version", () => {
  it("lets the next Save replace the version of the bar", async () => {
    await openWithMine();
    store().noteOutside(
      id,
      theirs(2, "theirs", { lineEnding: "crLf", hasBom: true }),
    );
    store().keepMine(id);
    expect(text()).toBe("one\nmine\nthree\n");
    expect(tab()).toMatchObject({
      accepted: "v2",
      isDirty: true,
      outside: null,
    });
    expect(write).not.toHaveBeenCalled();
    expect(await nextSave()).toEqual({
      text: "one\nmine\nthree\n",
      version: "v2",
      lineEnding: "crLf",
      hasBom: true,
    });
  });

  it("holds only for that version", async () => {
    await openWithMine();
    store().noteOutside(id, theirs(2, "theirs"));
    store().keepMine(id);
    store().noteOutside(id, theirs(3, "theirs again"));
    expect(tab()).toMatchObject({
      outside: { kind: "changed", version: "v3" },
      accepted: "v2",
    });
    expect(await store().save(id)).toBe(false);
    expect(write).not.toHaveBeenCalled();
  });

  it("means unsaved also when the user goes back to the text before", async () => {
    await openWithMine();
    store().noteOutside(id, theirs(2, "theirs"));
    store().keepMine(id);
    press(undo);
    expect(text()).toBe(TEXT);
    expect(tab().isDirty).toBe(true);
    press(redo);
    expect(tab().isDirty).toBe(true);
  });
});

describe("the difference", () => {
  it("keeps the version that it was opened with", async () => {
    await openWithMine();
    const shown = theirs(2, "zero\ntwo\nthree\n");
    store().noteOutside(id, shown);
    store().openDifference(id);
    expect(tab().difference).toEqual({ version: "v2" });
    store().noteOutside(id, theirs(3, "newer"));
    expect(tab()).toMatchObject({
      difference: { version: "v2" },
      outside: { version: "v3" },
      accepted: "v1",
    });
    expect(differenceOf(id)).toBe(shown);

    // One change is taken, the rest stays.
    type("zero\nmine\nthree\n");
    store().closeDifference(id);
    expect(text()).toBe("zero\nmine\nthree\n");
    expect(tab()).toMatchObject({
      accepted: "v2",
      difference: null,
      outside: { kind: "changed", version: "v3" },
      stamp: "s3",
      isDirty: true,
    });
    expect(differenceOf(id)).toBeNull();
    expect(await store().save(id)).toBe(false);
    expect(write).not.toHaveBeenCalled();
  });

  it("accepts what it has shown when it is closed", async () => {
    await openWithMine();
    store().noteOutside(
      id,
      theirs(2, "zero\ntwo\nthree\n", { lineEnding: "crLf" }),
    );
    store().openDifference(id);
    store().closeDifference(id);
    expect(tab()).toMatchObject({
      accepted: "v2",
      outside: null,
      difference: null,
      isDirty: true,
    });
    expect(outsideOf(id)).toBeNull();
    expect(await nextSave()).toMatchObject({
      text: "one\nmine\nthree\n",
      version: "v2",
      lineEnding: "crLf",
    });
  });

  it("takes the version that it shows, and asks about the newer one", async () => {
    await openWithMine("my first\nsecond\nmy last\n");
    store().noteOutside(id, theirs(2, "their first\nsecond\ntheir last\n"));
    store().openDifference(id);
    store().noteOutside(id, theirs(3, "x\nsecond\ny\n"));
    store().takeOther(id);
    expect(text()).toBe("their first\nsecond\ntheir last\n");
    expect(tab()).toMatchObject({
      accepted: "v2",
      stamp: "s3",
      isDirty: false,
      outside: { kind: "changed", version: "v3", readOnly: null },
      difference: null,
    });
    expect(outsideOf(id)?.version).toBe("v3");
    expect(press(undo)).toBe(true);
    expect(text()).toBe("my first\nsecond\nmy last\n");
    expect(tab().isDirty).toBe(true);
    expect(await store().save(id)).toBe(false);
    expect(write).not.toHaveBeenCalled();
  });

  it("asks nothing about a newer version with the same text", async () => {
    await openWithMine();
    store().noteOutside(id, theirs(2, "theirs\n"));
    store().openDifference(id);
    store().noteOutside(id, theirs(3, "theirs\n", { lineEnding: "crLf" }));
    store().takeOther(id);
    expect(tab()).toMatchObject({
      accepted: "v3",
      file: { lineEnding: "crLf" },
      outside: null,
      isDirty: false,
    });
  });

  it("says that the file was deleted after its version was taken", async () => {
    await openWithMine();
    store().noteOutside(id, theirs(2, "theirs\n"));
    store().openDifference(id);
    store().noteOutside(id, null);
    store().takeOther(id);
    expect(text()).toBe("theirs\n");
    expect(tab()).toMatchObject({
      accepted: "v2",
      stamp: null,
      outside: { kind: "deleted" },
      difference: null,
    });
  });

  it("leaves nothing to save when all of it was taken", async () => {
    await openWithMine();
    store().noteOutside(id, theirs(2, "theirs"));
    store().openDifference(id);
    type("theirs");
    expect(tab().isDirty).toBe(true);
    store().closeDifference(id);
    expect(tab()).toMatchObject({ isDirty: false, outside: null });
    press(undo);
    expect(text()).toBe("one\nmine\nthree\n");
    expect(tab().isDirty).toBe(true);
  });

  it("does not take the file from before for the one it has shown", async () => {
    await openWithMine();
    store().noteOutside(id, theirs(2, "theirs"));
    store().openDifference(id);
    // Somebody has put it back meanwhile.
    store().noteOutside(id, fileOf({ stamp: "s3" }));
    store().closeDifference(id);
    expect(tab()).toMatchObject({
      accepted: "v2",
      outside: { kind: "changed", version: "v1" },
      stamp: "s3",
    });
  });

  it("stays while the file is deleted, which is said after it", async () => {
    await openWithMine();
    store().noteOutside(id, theirs(2, "theirs"));
    store().openDifference(id);
    store().noteOutside(id, null);
    expect(tab().difference).toEqual({ version: "v2" });
    expect(await store().save(id, { creates: true })).toBe(false);
    store().closeDifference(id);
    expect(tab()).toMatchObject({
      difference: null,
      outside: { kind: "deleted" },
      stamp: null,
    });
    expect(write).not.toHaveBeenCalled();
  });

  it("opens with a save that was refused", async () => {
    await openWithMine();
    const file = theirs(2, "theirs");
    write.mockResolvedValueOnce({ kind: "changed", file });
    expect(await store().save(id)).toBe(false);
    expect(tab()).toMatchObject({
      outside: { kind: "changed", version: "v2", readOnly: null },
      difference: { version: "v2" },
      accepted: "v1",
      stamp: "s2",
      isDirty: true,
      isSaving: false,
    });
    expect(differenceOf(id)).toBe(file);
    expect(text()).toBe("one\nmine\nthree\n");
  });

  it("is not needed when the refused text is the one of the file", async () => {
    await openWithMine();
    const file = theirs(2, "one\nmine\nthree\n");
    write.mockResolvedValueOnce({ kind: "changed", file });
    expect(await store().save(id)).toBe(true);
    expect(tab()).toMatchObject({
      accepted: "v2",
      isDirty: false,
      outside: null,
      difference: null,
    });
  });
});

describe("a file that cannot be written any more", () => {
  it.each([
    ["too large", tooLarge(2)],
    ["binary", notText(2)],
  ])("and is %s leaves only its own version", async (_, file) => {
    await openWithMine();
    store().noteOutside(id, file);
    expect(tab()).toMatchObject({
      outside: {
        kind: "changed",
        version: file.version,
        readOnly: file.readOnly,
      },
      stamp: "s2",
      isDirty: true,
    });
    expect(text()).toBe("one\nmine\nthree\n");
    store().keepMine(id);
    store().openDifference(id);
    expect(tab()).toMatchObject({ accepted: "v1", difference: null });
    expect(tab().outside).not.toBeNull();

    store().takeOther(id);
    expect(tab()).toMatchObject({
      file: { readOnly: file.readOnly },
      accepted: file.version,
      outside: null,
      isDirty: false,
    });
    expect(await store().save(id)).toBe(false);
    expect(write).not.toHaveBeenCalled();
  });

  it("does not take empty own text for the text that nobody can show", async () => {
    await openWithMine("");
    store().noteOutside(id, notText(2));
    expect(tab()).toMatchObject({ accepted: "v1", isDirty: true });
    expect(tab().outside).not.toBeNull();
  });

  it.each(["noPermission", "mixedLineEndings"] as const)(
    "can be compared, but the bar stays: %s",
    async (readOnly) => {
      await openWithMine();
      store().noteOutside(id, theirs(2, "theirs", { readOnly }));
      store().keepMine(id);
      expect(tab().accepted).toBe("v1");
      store().openDifference(id);
      expect(tab().difference).toEqual({ version: "v2" });
      store().closeDifference(id);
      // Accepted, the own text could neither be saved nor changed.
      expect(tab()).toMatchObject({
        accepted: "v1",
        difference: null,
        outside: { kind: "changed", version: "v2", readOnly },
        file: { readOnly: null },
      });

      store().openDifference(id);
      type("theirs");
      store().closeDifference(id);
      expect(tab()).toMatchObject({
        accepted: "v2",
        outside: null,
        isDirty: false,
        file: { readOnly },
      });
    },
  );

  it("says so after a refused save, without a difference", async () => {
    await openWithMine();
    write.mockResolvedValueOnce({ kind: "changed", file: tooLarge(2) });
    expect(await store().save(id)).toBe(false);
    expect(tab()).toMatchObject({
      outside: { kind: "changed", version: null, readOnly: "tooLarge" },
      difference: null,
      problem: null,
    });
    expect(text()).toBe("one\nmine\nthree\n");
  });
});

describe("a deleted file", () => {
  it("keeps its tab and its text", async () => {
    await open();
    store().noteOutside(id, null);
    expect(text()).toBe(TEXT);
    expect(tab()).toMatchObject({
      outside: { kind: "deleted" },
      accepted: "v1",
      stamp: null,
      isDirty: false,
    });
    expect(hasUnsavedText(tab())).toBe(false);
    expect(lastSeen(tab())).toEqual({
      path: "a.ts",
      stamp: null,
      version: null,
    });
  });

  it("is what a text of the last commit means, too", async () => {
    await openWithMine();
    store().noteOutside(
      id,
      fileOf({ version: null, stamp: null, readOnly: "deleted" }),
    );
    expect(tab()).toMatchObject({
      outside: { kind: "deleted" },
      file: { readOnly: null },
    });
  });

  it.each([
    ["without permission", theirs(2, "theirs", { readOnly: "noPermission" })],
    ["too large", tooLarge(2)],
  ])("can be created from the text before one %s", async (_, other) => {
    for (const isDeletedFirst of [false, true]) {
      resetEditorForTests();
      store().setApi({ read, write } as Partial<EditorApi> as EditorApi);
      write.mockReset();
      await open(fileOf({ lineEnding: "crLf", hasBom: true }));
      type("mine\n");
      store().noteOutside(id, { ...other, lineEnding: "crLf", hasBom: true });
      store().takeOther(id);
      if (isDeletedFirst) store().noteOutside(id, null);
      press(undo);
      if (!isDeletedFirst) store().noteOutside(id, null);

      expect(readOnlyReason(tab())).toBeNull();
      expect(await store().save(id)).toBe(false);
      write.mockResolvedValueOnce({ kind: "saved", version: "v5", stamp: "s5" });
      expect(await store().save(id, { creates: true })).toBe(true);
      expect(write).toHaveBeenCalledExactlyOnceWith(
        shop,
        "a.ts",
        expect.objectContaining({ text: "mine\n", version: null }),
      );
      expect(readOnlyReason(tab())).toBeNull();
    }
  });

  it("keeps the line ending of a text when nobody can read the other one", async () => {
    await open(fileOf({ lineEnding: "crLf", hasBom: true }));
    type("mine\n");
    // Rust gives these, as it has read nothing.
    store().noteOutside(id, tooLarge(2));
    store().takeOther(id);
    press(undo);
    store().noteOutside(id, null);
    write.mockResolvedValueOnce({ kind: "saved", version: "v5", stamp: "s5" });
    expect(await store().save(id, { creates: true })).toBe(true);
    expect(write.mock.lastCall![2]).toMatchObject({
      lineEnding: "crLf",
      hasBom: true,
    });
  });

  it("is not created from a text that was never there", async () => {
    await open(fileOf({ text: "", readOnly: "notText" }));
    store().noteOutside(id, null);
    expect(readOnlyReason(tab())).toBe("notText");
    expect(await store().save(id, { creates: true })).toBe(false);
    expect(write).not.toHaveBeenCalled();
  });

  it("cannot be written again when it is back as it was", async () => {
    await openWithMine();
    const file = theirs(2, "theirs", { readOnly: "noPermission" });
    store().noteOutside(id, file);
    store().takeOther(id);
    press(undo);
    store().noteOutside(id, null);
    store().noteOutside(id, { ...file, stamp: "s3" });
    expect(tab().outside).toBeNull();
    expect(readOnlyReason(tab())).toBe("noPermission");
  });

  it("is only created again when the user says so", async () => {
    await openWithMine();
    store().noteOutside(id, null);
    expect(await store().save(id)).toBe(false);
    expect(write).not.toHaveBeenCalled();

    write.mockResolvedValueOnce({ kind: "saved", version: "v5", stamp: "s5" });
    expect(await store().save(id, { creates: true })).toBe(true);
    expect(write).toHaveBeenCalledExactlyOnceWith(
      shop,
      "a.ts",
      expect.objectContaining({ text: "one\nmine\nthree\n", version: null }),
    );
    expect(tab()).toMatchObject({
      accepted: "v5",
      stamp: "s5",
      outside: null,
      isDirty: false,
    });
  });

  it("can be created also without own changes", async () => {
    await open();
    store().noteOutside(id, null);
    write.mockResolvedValueOnce({ kind: "saved", version: "v1", stamp: "s5" });
    expect(await store().save(id, { creates: true })).toBe(true);
    expect(write).toHaveBeenCalledOnce();
  });

  it("is still deleted when it could not be created", async () => {
    await openWithMine();
    store().noteOutside(id, null);
    write.mockRejectedValueOnce(new Error("disk full"));
    expect(await store().save(id, { creates: true })).toBe(false);
    expect(tab()).toMatchObject({
      outside: { kind: "deleted" },
      problem: "disk full",
      stamp: null,
    });
    // That was about the last try.
    expect(await store().save(id)).toBe(false);
    expect(tab().problem).toBeNull();
  });

  it.each([
    ["another text", theirs(6, "theirs")],
    ["something large", tooLarge(6)],
  ])("is not replaced when %s is there again", async (_, file) => {
    await openWithMine();
    store().noteOutside(id, null);
    write.mockResolvedValueOnce({ kind: "changed", file });
    expect(await store().save(id, { creates: true })).toBe(false);
    expect(tab()).toMatchObject({
      outside: { kind: "changed", version: file.version },
      problem: null,
    });
    expect(text()).toBe("one\nmine\nthree\n");
  });

  it("asks which text is meant when somebody was faster, also without own changes", async () => {
    await open();
    store().noteOutside(id, null);
    write.mockResolvedValueOnce({ kind: "changed", file: theirs(2, "theirs") });
    expect(await store().save(id, { creates: true })).toBe(false);
    expect(text()).toBe(TEXT);
    expect(tab()).toMatchObject({
      outside: { kind: "changed", version: "v2" },
      difference: { version: "v2" },
      isDirty: false,
    });
    // The user wanted to have this one on the disk.
    store().closeDifference(id);
    expect(tab()).toMatchObject({ outside: null, isDirty: true });
    expect(await nextSave()).toMatchObject({ text: TEXT, version: "v2" });
  });

  it("is saved when somebody was faster with the same text", async () => {
    await open();
    store().noteOutside(id, null);
    write.mockResolvedValueOnce({ kind: "changed", file: theirs(2, TEXT) });
    expect(await store().save(id, { creates: true })).toBe(true);
    expect(tab()).toMatchObject({ outside: null, accepted: "v2" });
  });

  it("is loaded when it comes back, unless the user has own changes", async () => {
    await open();
    store().noteOutside(id, null);
    store().noteOutside(id, theirs(2, "theirs"));
    expect(text()).toBe("theirs");
    expect(tab()).toMatchObject({ outside: null, accepted: "v2" });

    type("mine");
    store().noteOutside(id, null);
    store().noteOutside(id, theirs(2, "theirs", { stamp: "s3" }));
    expect(text()).toBe("mine");
    expect(tab()).toMatchObject({ outside: null, stamp: "s3", isDirty: true });
    store().noteOutside(id, null);
    store().noteOutside(id, theirs(4, "other"));
    expect(tab().outside).toMatchObject({ kind: "changed", version: "v4" });
  });

  it("is loaded also when it was opened as the text of the last commit", async () => {
    await open(fileOf({ version: null, stamp: null, readOnly: "deleted" }));
    expect(lastSeen(tab())).toMatchObject({ stamp: null, version: null });
    store().noteOutside(id, theirs(2, "back"));
    expect(text()).toBe("back");
    expect(tab()).toMatchObject({
      file: { readOnly: null },
      accepted: "v2",
      stamp: "s2",
    });
  });
});
