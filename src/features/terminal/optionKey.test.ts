import { beforeEach, describe, expect, it } from "vitest";
import { isOptionMeta } from "./optionKey";

const send = (type: "keydown" | "keyup", code: string, altKey: boolean) =>
  document.body.dispatchEvent(
    new KeyboardEvent(type, { code, altKey, bubbles: true }),
  );
const down = (code: string, altKey = true) => send("keydown", code, altKey);
const up = (code: string) => send("keyup", code, false);

describe("the Option key", () => {
  beforeEach(() => {
    window.dispatchEvent(new Event("blur"));
  });

  it("types characters unless the user wants Meta", () => {
    down("AltLeft");
    expect(isOptionMeta("off")).toBe(false);
    expect(isOptionMeta("both")).toBe(true);
    expect(isOptionMeta("left")).toBe(true);
  });

  it("can be Meta on the left only", () => {
    down("AltRight");
    expect(isOptionMeta("left")).toBe(false);
    expect(isOptionMeta("both")).toBe(true);
    up("AltRight");
    down("AltLeft");
    down("KeyB");
    expect(isOptionMeta("left")).toBe(true);
    up("AltLeft");
    down("AltRight");
    expect(isOptionMeta("left")).toBe(false);
  });

  it("notices when it was released in another window", () => {
    down("AltLeft");
    window.dispatchEvent(new Event("blur"));
    down("KeyQ");
    expect(isOptionMeta("left")).toBe(false);

    down("AltLeft");
    down("KeyA", false);
    down("KeyQ");
    expect(isOptionMeta("left")).toBe(false);
  });
});
