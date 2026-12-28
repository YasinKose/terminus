import { fireEvent } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { swallowClickOf } from "./swallowClick";

const onClick = vi.fn();
const pointer = (type: "pointerUp" | "pointerDown" | "pointerCancel", id = 1) =>
  fireEvent[type](document.body, { pointerId: id });
const click = () => fireEvent.click(document.body);

beforeEach(() => {
  vi.useFakeTimers();
  onClick.mockReset();
  document.body.addEventListener("click", onClick);
});
afterEach(() => {
  document.body.removeEventListener("click", onClick);
  vi.useRealTimers();
});

it("swallows the click of letting go, and no other one", () => {
  swallowClickOf(1);
  // Another finger, for example.
  pointer("pointerUp", 2);
  click();
  expect(onClick).toHaveBeenCalledTimes(1);
  pointer("pointerUp");
  click();
  expect(onClick).toHaveBeenCalledTimes(1);
  click();
  expect(onClick).toHaveBeenCalledTimes(2);
});

it("does not wait for a click that does not come", () => {
  swallowClickOf(1);
  pointer("pointerUp");
  vi.runAllTimers();
  click();
  expect(onClick).toHaveBeenCalledTimes(1);
});

it.each(["pointerDown", "pointerCancel"] as const)(
  "is over with a %s, as nobody has told of letting go",
  (type) => {
    swallowClickOf(1);
    pointer(type);
    pointer("pointerUp");
    click();
    expect(onClick).toHaveBeenCalledTimes(1);
  },
);
