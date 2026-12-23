import { describe, expect, it } from "vitest";
import type { ScreenLine } from "@/features/terminal/screen";
import type { AgentQuestion } from "@/lib/tauri/claude";
import {
  FIRST,
  PLACE,
  recorded,
  SECOND,
  SEVERAL,
  WAY,
  WHICH,
} from "./fixtures/screens";
import {
  fieldHolds,
  messageField,
  showsQuestion,
  showsReview,
  UNTOUCHED,
  type QuestionLook,
} from "./screen";

const longOwn = Array.from({ length: 110 }, (_, n) => `kelime${n}`).join(" ");
const lines = Array.from({ length: 12 }, (_, n) => `satır ${n}`).join("\n");

describe("a question on the screen of Claude Code", () => {
  it("is known in every width, also when it does not fit", () => {
    expect(showsQuestion(recorded("plain", "question"), PLACE, UNTOUCHED)).toBe(
      true,
    );
    const only = true;
    const small = recorded("small", "question");
    expect(showsQuestion(small, PLACE, UNTOUCHED)).toBe(true);
    // The first lines of the question are above the screen, too.
    const cut = small.slice(4);
    expect(showsQuestion(cut, PLACE, UNTOUCHED, only)).toBe(true);
    // Another one of the same call could end in the same way.
    expect(showsQuestion(cut, PLACE, UNTOUCHED)).toBe(false);
    // Lines can only be missing when Claude Code says so.
    const whole = recorded("plain", "question");
    const first = whole.findIndex(({ text }) => text.includes("1. Ayrı"));
    expect(showsQuestion(whole.slice(first), PLACE, UNTOUCHED, only)).toBe(
      false,
    );
  });

  it("is not known when what counts is above the screen", () => {
    const more = { text: "  ↑ 5 more lines", plain: "  ↑ 5 more lines" };
    const cutAt = (screen: ScreenLine[], start: string) => {
      const from = screen.findIndex(({ text }) => text.includes(start));
      const end = screen.findIndex(({ text }) =>
        /to (?:submit|select|navigate)|esc to/.test(text),
      );
      expect(from).toBeGreaterThan(0);
      expect(end).toBeGreaterThan(from);
      return [...screen.slice(from, end), more, ...screen.slice(end)];
    };
    const one = recorded("severalAndOwn", "one");
    const look = { cursor: 1, checked: [1] };
    expect(showsQuestion(cutAt(one, "1. "), SEVERAL, look, true)).toBe(true);
    for (const checked of [[], [1], [1, 3]]) {
      const other = { cursor: 1, checked };
      expect(showsQuestion(cutAt(one, "2. "), SEVERAL, other, true)).toBe(false);
    }
    // The boxes were seen before the text was written.
    const own = { cursor: 4, checked: [1, 4], own: "kendi sözüm" };
    const written = recorded("severalAndOwn", "own");
    expect(showsQuestion(cutAt(written, "4. "), SEVERAL, own, true)).toBe(true);
    const otherOwn = { ...own, own: "sözüm" };
    expect(showsQuestion(cutAt(written, "4. "), SEVERAL, otherOwn, true)).toBe(
      false,
    );
  });

  it("is known when its hints do not fit", () => {
    const own = "kendi sözüm";
    for (const width of ["narrow", "half"] as const) {
      const shows = (
        step: "first" | "own" | "next" | "second",
        question: AgentQuestion,
        look: QuestionLook,
      ) => showsQuestion(recorded(width, step), question, look);
      expect(shows("first", SEVERAL, UNTOUCHED)).toBe(true);
      expect(shows("first", FIRST, UNTOUCHED)).toBe(false);
      expect(shows("own", SEVERAL, { cursor: 4, checked: [1, 4], own })).toBe(
        true,
      );
      const next = { cursor: "next", checked: [1, 4], own } as const;
      expect(shows("next", SEVERAL, { ...next, checked: [1, 4] })).toBe(true);
      expect(shows("own", SEVERAL, { ...next, checked: [1, 4] })).toBe(false);
      expect(shows("second", FIRST, UNTOUCHED)).toBe(true);
    }
  });

  it("is known when the hint in the field does not fit", () => {
    const narrow = recorded("twoSingle", "field").map(({ text }) => {
      const cut = text.replace(/Type something.*/, "Type something …");
      return { text: cut, plain: cut };
    });
    expect(showsQuestion(narrow, FIRST, { cursor: 3, checked: [] })).toBe(true);
  });

  it("is not taken for one whose words end in the same way", () => {
    const longer = (text: string) =>
      recorded("twoSingle", "second").flatMap((line) =>
        line.text.includes("İkinci soru?")
          ? text.split("\n").map((part) => ({ text: part, plain: part }))
          : [line],
      );
    const same = { ...SECOND, question: "soru?" };
    expect(showsQuestion(longer("  soru?"), same, UNTOUCHED)).toBe(true);
    for (const other of ["  İkinci soru?", "  İkinci\n  soru?"]) {
      expect(showsQuestion(longer(other), same, UNTOUCHED)).toBe(false);
    }
  });

  it("is not known when its beginning is above the screen", () => {
    const second = recorded("twoSingle", "second");
    const from = second.findIndex(({ text }) => text.includes("İkinci soru?"));
    const end = second.findIndex(({ text }) => text.includes("esc to cancel"));
    const more = { text: "  ↑ 2 more lines", plain: "  ↑ 2 more lines" };
    const cut = [...second.slice(from, end), more, ...second.slice(end)];
    // More of it could stand above that.
    expect(showsQuestion(cut, SECOND, UNTOUCHED)).toBe(false);
    expect(showsQuestion(cut, SECOND, UNTOUCHED, true)).toBe(true);
  });

  it("keeps to every sign of it but the line that is drawn beside it", () => {
    const [plain] = [recorded("twoSingle", "first")];
    const lined = { ...FIRST, question: "Birinci │ soru?" };
    expect(showsQuestion(plain, lined, UNTOUCHED)).toBe(false);
  });

  it("is not known with something else under it", () => {
    const more = recorded("half", "second").flatMap((line) =>
      line.text.includes("esc to cancel")
        ? [{ text: "    4. Chat about this", plain: "" }, line]
        : [line],
    );
    expect(showsQuestion(more, FIRST, UNTOUCHED)).toBe(false);
  });

  it("is not taken for another one", () => {
    const first = recorded("twoSingle", "first");
    expect(showsQuestion(first, FIRST, UNTOUCHED)).toBe(true);
    expect(showsQuestion(first, SECOND, UNTOUCHED)).toBe(false);
    const [card, transfer] = FIRST.options;
    const others = [
      { ...FIRST, options: [transfer!, card!] },
      { ...FIRST, options: [card!] },
      { ...FIRST, options: [card!, { ...transfer!, description: "" }] },
      { ...FIRST, multiSelect: true },
    ];
    for (const other of others) {
      expect(showsQuestion(first, other, UNTOUCHED)).toBe(false);
    }
    expect(
      showsQuestion(recorded("permission", "permission"), FIRST, UNTOUCHED),
    ).toBe(false);
    expect(showsQuestion([], FIRST, UNTOUCHED)).toBe(false);
  });

  it("tells where the cursor is and what is chosen", () => {
    const field = recorded("twoSingle", "field");
    expect(showsQuestion(field, FIRST, UNTOUCHED)).toBe(false);
    expect(showsQuestion(field, FIRST, { cursor: 3, checked: [] })).toBe(true);

    const looks = [
      ["first", { cursor: 1, checked: [] }],
      ["one", { cursor: 1, checked: [1] }],
      ["field", { cursor: 1, checked: [1, 4] }],
      ["own", { cursor: 4, checked: [1, 4], own: "kendi sözüm" }],
      ["next", { cursor: "next", checked: [1, 4], own: "kendi sözüm" }],
    ] as const;
    for (const [step] of looks) {
      const same = looks.filter(([, look]) =>
        showsQuestion(recorded("severalAndOwn", step), SEVERAL, {
          ...look,
          checked: [...look.checked],
        }),
      );
      expect(same.map(([name]) => name)).toEqual([step]);
    }
    expect(
      showsQuestion(recorded("several", "next"), SEVERAL, {
        cursor: "next",
        checked: [1, 3],
      }),
    ).toBe(true);
  });

  it("is known after another one was answered", () => {
    expect(
      showsQuestion(recorded("singleAndSeveral", "first"), WAY, UNTOUCHED),
    ).toBe(true);
    const second = recorded("singleAndSeveral", "second");
    expect(showsQuestion(second, WHICH, UNTOUCHED)).toBe(true);
    const both = recorded("singleAndSeveral", "both");
    expect(showsQuestion(both, WHICH, { cursor: 1, checked: [1, 3] })).toBe(
      true,
    );
  });

  it("shows an own answer as it was written", () => {
    const own = { cursor: 3, checked: [], own: longOwn };
    expect(showsQuestion(recorded("longOwn", "own"), FIRST, own)).toBe(true);
    const short = { ...own, own: longOwn.slice(0, -1) };
    expect(showsQuestion(recorded("longOwn", "own"), FIRST, short)).toBe(false);
    expect(
      showsQuestion(recorded("longOwn", "lines"), SECOND, {
        ...own,
        own: lines,
      }),
    ).toBe(true);
  });
});

describe("the list of the answers", () => {
  it("has to be right before it is sent", () => {
    const review = recorded("singleAndSeveral", "review");
    const answers = ["Havale", "Kart, Nakit"];
    expect(showsReview(review, [WAY, WHICH], answers)).toBe(true);
    expect(showsReview(review, [WAY, WHICH], ["Kart", "Kart, Nakit"])).toBe(
      false,
    );
    expect(showsReview(review, [WAY, WHICH], ["Havale", "Kart"])).toBe(false);
    expect(
      showsReview(recorded("singleAndSeveral", "both"), [WAY, WHICH], answers),
    ).toBe(false);
  });

  it("can be longer than the screen", () => {
    const review = recorded("longOwn", "review");
    expect(showsReview(review, [FIRST, SECOND], [longOwn, lines])).toBe(true);
    expect(showsReview(review, [FIRST, SECOND], [longOwn, "satır 1"])).toBe(
      false,
    );
  });
});

describe("the field for a message", () => {
  it("is found, and what stands in it", () => {
    expect(messageField(recorded("message", "empty"))).toBe("");
    expect(messageField(recorded("message", "typed"))).toBe("kisa");
    expect(messageField(recorded("vim", "insert"))).toBe("");
    expect(messageField(recorded("vim", "normal"))).toBe("");
    expect(messageField(recorded("suggestion", "after"))).toBe("");
  });

  it("is not there while something is asked", () => {
    for (const screen of [
      recorded("message", "dialog"),
      recorded("permission", "permission"),
      recorded("twoSingle", "first"),
      recorded("small", "question"),
      [],
    ]) {
      expect(messageField(screen)).toBeNull();
    }
  });

  it("does not count a hint as a text", () => {
    const rule = { text: "─".repeat(40), plain: "─".repeat(40) };
    const field = (text: string, plain: string) =>
      messageField([rule, { text, plain }, rule]);
    expect(field("❯ write the tests", "❯")).toBe("");
    expect(field("❯ write the tests", "❯ write")).toBe("write");
    expect(field("! ls", "! ls")).toBeNull();
    // A line that the user has drawn is a text, too.
    expect(field("❯ │", "❯ │")).toBe("│");
    expect(fieldHolds("│hello", "hello")).toBe(false);
  });

  it("holds a text also when it is too long to be shown", () => {
    const typed = messageField(recorded("vim", "pasted"));
    expect(fieldHolds(typed, "testleri yaz")).toBe(true);
    expect(fieldHolds(typed, "testleri yazma")).toBe(false);
    expect(fieldHolds("[Pastedtext#2+7lines]", lines)).toBe(true);
    // Something else stands there too.
    expect(fieldHolds(messageField(recorded("message", "lines")), lines)).toBe(
      false,
    );
    expect(fieldHolds(null, "")).toBe(false);
  });
});
