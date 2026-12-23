import { describe, expect, it } from "vitest";
import type { ClaudeAsks } from "@/lib/tauri/claude";
import { START, walk, type OpenQuestion, type Walk } from "./questionQueue";

const asked = (key: string, count = 1): OpenQuestion => {
  const question = {
    question: key,
    header: key,
    multiSelect: false,
    options: [{ label: "Yes", description: "" }],
    hasPreview: false,
  };
  const asks: ClaudeAsks = {
    kind: "questions",
    call: key,
    before: null,
    questions: Array.from({ length: count }, () => question),
  };
  return {
    key,
    terminal: { sessionId: key } as OpenQuestion["terminal"],
    look: { claude: key } as OpenQuestion["look"],
    asks,
  };
};
const found = (state: Walk, ...keys: string[]) =>
  walk(state, { type: "found", open: keys.map((key) => asked(key)) });
const next = (state: Walk) => walk(state, { type: "next" });
const answered = (state: Walk) => walk(state, { type: "answered" });
const current = (state: Walk) => state.current?.key ?? null;
const order = (state: Walk) => state.order.map(({ key }) => key);

describe("going through the questions", () => {
  it("begins with the first and comes back to what was left", () => {
    let state = found(START, "a", "b", "c");
    expect(current(state)).toBe("a");
    state = next(state);
    expect(current(state)).toBe("b");
    state = answered(state);
    expect(current(state)).toBe("c");
    state = answered(state);
    expect(current(state)).toBe("a");
    expect(current(answered(state))).toBeNull();
  });

  it("stays at the one that the user looks at", () => {
    let state = next(found(START, "a", "b"));
    // Another one waits longer, and this one is no longer asked.
    state = found(state, "z", "a");
    expect(current(state)).toBe("b");
    expect(order(state)).toEqual(["a", "b", "z"]);
    expect(current(next(state))).toBe("z");
  });

  it("does not show an answer that is still on its way as a question", () => {
    const state = found(answered(found(START, "a", "b")), "a", "b");
    expect(current(state)).toBe("b");
    expect(state.open?.map(({ key }) => key)).toEqual(["b"]);
    // It still counts as one of them.
    expect(order(state)).toEqual(["a", "b"]);
  });

  it("drops those that were answered elsewhere, and counts every part", () => {
    let state = walk(START, {
      type: "found",
      open: [asked("a"), asked("b", 3), asked("c")],
    });
    expect(state.order.map(({ count }) => count)).toEqual([1, 3, 1]);
    state = found(state, "a", "c");
    expect(order(state)).toEqual(["a", "c"]);
  });

  it("shows the first one that comes when there was none", () => {
    const state = found(START);
    expect(state.open).toEqual([]);
    expect(current(state)).toBeNull();
    expect(current(found(state, "a"))).toBe("a");
  });
});
