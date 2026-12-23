import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setClaudeApi } from "@/features/claude/resume";
import type { ScreenLine } from "@/features/terminal/screen";
import type {
  ClaudeAnswers,
  ClaudeKeys,
  ClaudeLook,
  ClaudeSeen,
} from "@/lib/tauri/claude";
import { fakeClaudeApi } from "@/test/claudeApi";
import {
  FIRST,
  recorded,
  SECOND,
  SEVERAL,
  WAY,
  WHICH,
} from "./fixtures/screens";
import { canAnswer, passAnswers, passMessage, type AskedQuestions } from "./pass";

let screen: ScreenLine[] = [];
vi.mock("@/features/terminal/runtime", async (original) => ({
  ...(await original<object>()),
  getDefaultTerminalRuntimeRegistryIfInitialized: () => ({
    get: (id: string) => (id === "s1" ? { screen: () => screen } : undefined),
  }),
}));

const idle: ClaudeLook = {
  claude: "c1",
  process: "7-1",
  state: "idle",
  since: 100,
  asks: null,
  typed: 5,
  canType: true,
};
let look: ClaudeLook | null;
let answers: ClaudeAnswers | null;
/** What the screen shows after each press; the last one stays. */
let shows: ScreenLine[][];
let pressed: ClaudeKeys[];
let typed: number;
let seen: ClaudeSeen | null;

const start = (...screens: ScreenLine[][]) => {
  [screen, ...shows] = screens as [ScreenLine[], ...ScreenLine[][]];
};

beforeEach(() => {
  vi.useFakeTimers();
  look = idle;
  answers = null;
  pressed = [];
  typed = 5;
  seen = null;
  setClaudeApi(
    fakeClaudeApi({
      look: async () => look,
      answers: async () => answers,
      type: async (_id, nextSeen, nextTyped, keys) => {
        if (nextTyped !== typed) return null;
        seen = nextSeen;
        typed += 1;
        pressed.push(keys);
        const next = shows.shift();
        // Claude Code takes a moment to draw.
        if (next) setTimeout(() => (screen = next), 120);
        return typed;
      },
    }),
  );
});
afterEach(() => vi.useRealTimers());

async function result<T>(promise: Promise<T>): Promise<T> {
  await vi.advanceTimersByTimeAsync(12_000);
  return promise;
}

const to = { claude: "c1", process: "7-1", since: null };
const empty = recorded("vim", "insert");
const written = recorded("vim", "pasted");

describe("a message for an agent", () => {
  it("is written and sent, once each is seen", async () => {
    start(empty, written, empty);
    expect(await result(passMessage("s1", "testleri yaz", to))).toBe("done");
    expect(pressed).toEqual([
      { key: "text", text: "testleri yaz" },
      { key: "enter" },
    ]);
    expect(seen).toEqual({ claude: "c1", process: "7-1", since: null });
  });

  it("is no shell command, whatever it begins with", async () => {
    start(empty, recorded("vim", "pasted"), empty);
    await result(passMessage("s1", "!testleri yaz", to));
    expect(pressed[0]).toEqual({ key: "text", text: " !testleri yaz" });
  });

  it("does not become a command of Claude Code", async () => {
    start(empty, written, empty);
    for (const text of ["/clear", " /login", "/login sayfası bozuk", "/a:b c"]) {
      expect(await result(passMessage("s1", text, to))).toBe("command");
    }
    expect(pressed).toEqual([]);
    for (const text of ["/tmp/x dosyasına bak", "/", "a /login"]) {
      start(empty, written, empty);
      typed = 5;
      await result(passMessage("s1", text, to));
      expect(pressed.shift()).toEqual({ key: "text", text });
      pressed = [];
    }
  });

  it("is not kept in the field by a backslash at its end", async () => {
    start(empty, written, empty);
    await result(passMessage("s1", "C:\\temp\\", to));
    expect(pressed[0]).toEqual({ key: "text", text: "C:\\temp\\ " });
  });

  it("is not taken for the name of a file to complete", async () => {
    start(empty, written, empty);
    await result(passMessage("s1", "bak @README.md", to));
    expect(pressed[0]).toEqual({ key: "text", text: "bak @README.md " });
    pressed = [];
    typed = 5;
    start(empty, written, empty);
    await result(passMessage("s1", "yaz: a@b.c d", to));
    expect(pressed[0]).toEqual({ key: "text", text: "yaz: a@b.c d" });
  });

  it("does not go to another session or another moment", async () => {
    start(empty);
    const pass = (more = {}) =>
      result(passMessage("s1", "testleri yaz", { ...to, ...more }));
    look = null;
    expect(await pass()).toBe("changed");
    look = { ...idle, claude: "c2" };
    expect(await pass()).toBe("changed");
    look = { ...idle, process: "8-1" };
    expect(await pass()).toBe("changed");
    look = idle;
    expect(await pass({ since: 99 })).toBe("changed");
    look = { ...idle, state: "blocked", asks: { kind: "dialog" } };
    expect(await pass()).toBe("waiting");
    look = { ...idle, canType: false };
    expect(await pass()).toBe("notPossible");
    expect(pressed).toEqual([]);
  });

  it("leaves alone what the user has begun there", async () => {
    start(recorded("message", "typed"));
    expect(await result(passMessage("s1", "testleri yaz", to))).toBe(
      "unfinished",
    );
    start(recorded("message", "dialog"));
    expect(await result(passMessage("s1", "testleri yaz", to))).toBe("unseen");
    expect(pressed).toEqual([]);
  });

  it("is not sent when something else stands there", async () => {
    start(empty, recorded("message", "typed"));
    expect(await result(passMessage("s1", "testleri yaz", to))).toBe("half");
    expect(pressed).toEqual([{ key: "text", text: "testleri yaz" }]);
  });

  it("does not count as sent while it still stands there", async () => {
    start(empty, written);
    expect(await result(passMessage("s1", "testleri yaz", to))).toBe("half");
  });

  it("counts as sent only when the field is seen empty", async () => {
    const others = [[], recorded("message", "dialog"), recorded("message", "typed")];
    for (const other of others) {
      typed = 5;
      start(empty, written, other);
      expect(await result(passMessage("s1", "testleri yaz", to))).toBe("half");
    }
  });

  it("stops when the user types there", async () => {
    start(empty, written);
    const passed = passMessage("s1", "testleri yaz", to);
    await vi.advanceTimersByTimeAsync(10);
    typed += 1;
    expect(await result(passed)).toBe("half");
    expect(pressed).toHaveLength(1);
  });
});

const ask = (...questions: AskedQuestions["questions"]): AskedQuestions => {
  const asks = {
    kind: "questions" as const,
    call: "t1",
    before: null,
    questions,
  };
  look = { ...idle, state: "blocked", asks };
  return asks;
};
const digit = (number: number) => ({ key: "digit", digit: number });

describe("the answers of the user", () => {
  it("choose by the number, when that is what the question shows", async () => {
    start(recorded("twoSingle", "first"));
    const asked = ask(FIRST);
    answers = { declined: false, answers: ["Havale"] };
    const passed = passAnswers("s1", "c1", asked, [{ chosen: [2], own: null }]);
    expect(await result(passed)).toBe("done");
    expect(pressed).toEqual([digit(2)]);
    expect(seen).toEqual({ claude: "c1", process: "7-1", since: 100 });
  });

  it("wait a moment after the question has appeared", async () => {
    start([], recorded("twoSingle", "done"));
    setTimeout(() => (screen = recorded("twoSingle", "first")), 1_000);
    void passAnswers("s1", "c1", ask(FIRST), [{ chosen: [2], own: null }]);
    await vi.advanceTimersByTimeAsync(1_200);
    expect(pressed).toEqual([]);
    await vi.advanceTimersByTimeAsync(300);
    expect(pressed).toEqual([digit(2)]);
  });

  it("press nothing when another question stands there", async () => {
    start(recorded("twoSingle", "first"));
    const given = [{ chosen: [2], own: null }];
    expect(await result(passAnswers("s1", "c1", ask(SECOND), given))).toBe(
      "unseen",
    );
    const asked = ask(FIRST);
    const other = { ...asked, call: "t0" };
    expect(await result(passAnswers("s1", "c1", other, given))).toBe("changed");
    const preview = ask({ ...FIRST, hasPreview: true });
    expect(await result(passAnswers("s1", "c1", preview, given))).toBe(
      "notPossible",
    );
    expect(pressed).toEqual([]);
  });

  it("can go with own words into one of several questions", async () => {
    for (const width of ["narrow", "half"] as const) {
      pressed = [];
      typed = 5;
      const steps = [
        "first",
        "one",
        "field",
        "own",
        "next",
        "second",
        "review",
        "done",
      ] as const;
      start(...steps.map((step) => recorded(width, step)));
      const own = "kendi sözüm";
      answers = { declined: false, answers: [`Kart, ${own}`, "Havale"] };
      const passed = passAnswers("s1", "c1", ask(SEVERAL, FIRST), [
        { chosen: [1], own },
        { chosen: [2], own: null },
      ]);
      expect(await result(passed)).toBe("done");
      expect(pressed).toEqual([
        digit(1),
        digit(4),
        { key: "text", text: own },
        { key: "tab" },
        { key: "enter" },
        digit(2),
        { key: "enter" },
      ]);
    }
  });

  it("go through several questions and what they were", async () => {
    start(
      recorded("twoSingle", "first"),
      recorded("twoSingle", "field"),
      recorded("twoSingle", "own"),
      recorded("twoSingle", "second"),
      recorded("twoSingle", "review"),
      recorded("twoSingle", "done"),
    );
    const own = "kendi sözüm\nikinci satır";
    answers = { declined: false, answers: [own, "Kart"] };
    const passed = passAnswers("s1", "c1", ask(FIRST, SECOND), [
      { chosen: [], own },
      { chosen: [1], own: null },
    ]);
    expect(await result(passed)).toBe("done");
    expect(pressed).toEqual([
      digit(3),
      { key: "text", text: own },
      { key: "enter" },
      digit(1),
      { key: "enter" },
    ]);
  });

  it("choose several, with words of the user", async () => {
    start(
      recorded("severalAndOwn", "first"),
      recorded("severalAndOwn", "one"),
      recorded("severalAndOwn", "field"),
      recorded("severalAndOwn", "own"),
      recorded("severalAndOwn", "next"),
    );
    answers = { declined: false, answers: ["Kart, kendi sözüm"] };
    const passed = passAnswers("s1", "c1", ask(SEVERAL), [
      { chosen: [1], own: "kendi sözüm" },
    ]);
    expect(await result(passed)).toBe("done");
    expect(pressed).toEqual([
      digit(1),
      digit(4),
      { key: "text", text: "kendi sözüm" },
      { key: "tab" },
      { key: "enter" },
    ]);
  });

  it("choose several in one of several questions", async () => {
    start(
      recorded("singleAndSeveral", "first"),
      recorded("singleAndSeveral", "second"),
      recorded("singleAndSeveral", "one"),
      recorded("singleAndSeveral", "both"),
      recorded("singleAndSeveral", "review"),
    );
    answers = { declined: false, answers: ["Havale", "Kart, Nakit"] };
    const passed = passAnswers("s1", "c1", ask(WAY, WHICH), [
      { chosen: [2], own: null },
      { chosen: [3, 1], own: null },
    ]);
    expect(await result(passed)).toBe("done");
    expect(pressed).toEqual([
      digit(2),
      digit(1),
      digit(3),
      { key: "tab" },
      { key: "enter" },
    ]);
  });

  it("tell when a space is missing", async () => {
    start(
      recorded("twoSingle", "first"),
      recorded("twoSingle", "field"),
      recorded("twoSingle", "own"),
    );
    const own = "kendi sözüm\nikinci satır";
    const give = () =>
      result(passAnswers("s1", "c1", ask(FIRST), [{ chosen: [], own }]));
    answers = { declined: false, answers: ["kendi sözüm ikinci  satır "] };
    expect(await give()).toBe("done");
    typed = 5;
    start(
      recorded("twoSingle", "first"),
      recorded("twoSingle", "field"),
      recorded("twoSingle", "own"),
    );
    answers = { declined: false, answers: ["kendisözüm ikinci satır"] };
    expect(await give()).toBe("different");
  });

  it("are not sent when it is not known since when it waits", async () => {
    start(recorded("twoSingle", "first"));
    const asked = ask(FIRST);
    look = { ...look!, since: null };
    const given = [{ chosen: [2], own: null }];
    expect(await result(passAnswers("s1", "c1", asked, given))).toBe(
      "notPossible",
    );
    expect(canAnswer(look, asked)).toBe(false);
  });

  it("tell when Claude has another answer, or none", async () => {
    const given = [{ chosen: [2], own: null }];
    start(recorded("twoSingle", "first"));
    answers = { declined: false, answers: ["Kart"] };
    expect(await result(passAnswers("s1", "c1", ask(FIRST), given))).toBe(
      "different",
    );
    typed = 5;
    answers = { declined: true, answers: [] };
    expect(await result(passAnswers("s1", "c1", ask(FIRST), given))).toBe(
      "different",
    );
    typed = 5;
    answers = null;
    expect(await result(passAnswers("s1", "c1", ask(FIRST), given))).toBe(
      "half",
    );
  });
});
