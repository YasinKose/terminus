import { describe, expect, it } from "vitest";
import { firstStop, orderForSwitching, stepFrom } from "./switchModel";

const open = ["a", "b", "c", "d", "e"];
const isStarted = (id: string) => id !== "b" && id !== "e";

describe("orderForSwitching", () => {
  it("puts the current one first, then those used last, then the running ones", () => {
    const facts = { current: "c", recent: ["d", "c"], isStarted };
    expect(orderForSwitching(open, facts)).toEqual(["c", "d", "a", "b", "e"]);
  });

  it("leaves out what was closed since", () => {
    const facts = { current: "gone", recent: ["closed", "a"], isStarted };
    expect(orderForSwitching(["a", "c"], facts)).toEqual(["a", "c"]);
  });
});

describe("firstStop", () => {
  const ids = ["c", "d", "a", "b", "e"];

  it("is the one used before, or the last running one backwards", () => {
    expect(firstStop(ids, { current: "c", isStarted }, 1)).toBe("d");
    expect(firstStop(ids, { current: "c", isStarted }, -1)).toBe("a");
  });

  it("never is one that would have to be started", () => {
    const only = { current: "c", isStarted: (id: string) => id === "c" };
    expect(firstStop(ids, only, 1)).toBe("c");
    expect(firstStop(ids, { current: null, isStarted: () => false }, 1)).toBeNull();
  });
});

describe("stepFrom", () => {
  it("goes round in both directions", () => {
    expect(stepFrom(["a", "b"], "b", 1)).toBe("a");
    expect(stepFrom(["a", "b"], "a", -1)).toBe("b");
  });

  it("begins at an end when nothing is selected", () => {
    expect(stepFrom(["a", "b"], null, 1)).toBe("a");
    expect(stepFrom(["a", "b"], "gone", -1)).toBe("b");
    expect(stepFrom([], "a", 1)).toBeNull();
  });
});
