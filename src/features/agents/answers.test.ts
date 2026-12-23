import { describe, expect, it } from "vitest";
import { answerOf, choose, NEW_DRAFT } from "./answers";

const options = ["A", "B", "C"].map((label) => ({ label, description: "" }));
const one = { options, multiSelect: false };
const several = { options, multiSelect: true };

describe("an answer", () => {
  it("is the option on which the user stands", () => {
    const draft = choose(one, NEW_DRAFT, 2);
    expect(answerOf(one, NEW_DRAFT)).toEqual({ chosen: [1], own: null });
    expect(answerOf(one, draft)).toEqual({ chosen: [2], own: null });
  });

  it("is what they have written only where they stand on it", () => {
    const draft = { ...NEW_DRAFT, cursor: 4, own: " Neither.\nAsk. " };
    expect(answerOf(one, draft)).toEqual({
      chosen: [],
      own: "Neither.\nAsk.",
    });
    expect(answerOf(one, { ...draft, cursor: 2 })).toEqual({
      chosen: [2],
      own: null,
    });
    expect(answerOf(one, { ...draft, own: "  " })).toBeNull();
  });

  it("takes several, and their own words with them", () => {
    let draft = choose(several, NEW_DRAFT, 3);
    draft = choose(several, draft, 1);
    expect(answerOf(several, draft)?.chosen).toEqual([1, 3]);
    draft = choose(several, draft, 3);
    expect(answerOf(several, { ...draft, own: "D" })).toEqual({
      chosen: [1],
      own: "D",
    });
    expect(answerOf(several, choose(several, draft, 1))).toBeNull();
  });
});
