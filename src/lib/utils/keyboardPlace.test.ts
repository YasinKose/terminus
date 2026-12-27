import { afterEach, expect, it } from "vitest";
import {
  noteKeyboard,
  whoHasKeyboard,
  whoLostKeyboard,
} from "./keyboardPlace";

function add<T extends keyof HTMLElementTagNameMap>(tag: T) {
  const element = document.createElement(tag);
  element.tabIndex = -1;
  document.body.append(element);
  return element;
}

afterEach(() => document.body.replaceChildren());

it("is what has the focus, or had it last when nobody has", () => {
  const [first, second] = [add("button"), add("button")];
  first.focus();
  expect(whoHasKeyboard()).toBe(first);
  first.blur();
  expect(whoHasKeyboard()).toBe(first);
  second.focus();
  second.blur();
  expect(whoHasKeyboard()).toBe(second);
  second.remove();
  expect(whoHasKeyboard()).toBeNull();
});

it("knows what has gone with the keyboard, until something else gets it", () => {
  const [first, second] = [add("button"), add("button")];
  first.focus();
  expect(whoLostKeyboard()).toBeNull();
  first.blur();
  expect(whoLostKeyboard()).toBeNull();
  first.remove();
  expect(whoLostKeyboard()).toBe(first);
  second.focus();
  expect(whoLostKeyboard()).toBeNull();
  second.remove();
  expect(whoLostKeyboard()).toBe(second);
});

it("takes the part in the middle for nobody", () => {
  const field = add("input");
  const main = add("main");
  field.focus();
  main.focus();
  expect(main).toHaveFocus();
  expect(whoHasKeyboard()).toBe(field);
  main.blur();
  expect(whoHasKeyboard()).toBe(field);
});

it("goes by a click that means a place, until another one gets it", () => {
  const [field, pane] = [add("input"), add("div")];
  field.focus();
  field.blur();
  noteKeyboard(pane);
  expect(whoHasKeyboard()).toBe(pane);
  field.focus();
  expect(whoHasKeyboard()).toBe(field);
});
