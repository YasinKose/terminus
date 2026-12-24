import { act, cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it } from "vitest";
import { focusTerminal } from "./focusTerminal";
import { StoppedTerminal } from "./StoppedTerminal";
import { resetTerminalStoreForTests, useTerminalStore } from "./terminalStore";

const terminal = () => useTerminalStore.getState();
const card = (focused: boolean) => (
  <>
    <textarea />
    <StoppedTerminal
      sessionId="t1"
      projectId="p1"
      memory={{ stopped: true }}
      focused={focused}
    />
  </>
);
const button = () => screen.getByRole("button", { name: "Start terminal" });

beforeEach(resetTerminalStoreForTests);
afterEach(cleanup);

it("gets the keyboard once its programs have ended", () => {
  terminal().ensureSession("t1", "p1");
  render(card(true));
  expect(screen.queryByText(/Nothing runs here/)).toBeNull();
  act(() => terminal().removeSession("t1"));
  expect(button()).toHaveFocus();
  expect(screen.getByText(/Nothing runs here/)).toBeVisible();
});

it("leaves the keyboard to a field that the user went to meanwhile", () => {
  terminal().ensureSession("t1", "p1");
  const { rerender } = render(card(true));
  screen.getByRole("textbox").focus();
  act(() => terminal().removeSession("t1"));
  expect(screen.getByRole("textbox")).toHaveFocus();
  // Until they select the terminal.
  rerender(card(false));
  rerender(card(true));
  expect(button()).toHaveFocus();
});

it("gets the keyboard with a click anywhere on it", async () => {
  render(card(true));
  screen.getByRole("textbox").focus();
  await userEvent.click(screen.getByText(/Nothing runs here/));
  expect(button()).toHaveFocus();
});

it("gets the keyboard back like any other terminal", () => {
  render(card(false));
  focusTerminal("t2");
  expect(button()).not.toHaveFocus();
  focusTerminal("t1");
  expect(button()).toHaveFocus();
});
