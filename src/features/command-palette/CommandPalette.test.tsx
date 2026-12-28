import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { toast } from "sonner";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useUiStore } from "@/features/ui/uiStore";
import i18n from "@/i18n";
import { CommandPalette } from "./CommandPalette";
import type { CommandContext } from "./commandRegistry";

const newTerminal = vi.fn();
const stopTerminal = vi.fn();
const shown: string[] = [];

beforeEach(() => {
  shown.length = 0;
  newTerminal.mockClear();
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  Element.prototype.scrollIntoView = function (this: Element) {
    shown.push(this.textContent ?? "");
  };
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(Element.prototype, "scrollIntoView");
});

function open() {
  const context = {
    newTerminal,
    stopTerminal,
    newTerminalChoices: ["Ubuntu", "Git Bash", "PowerShell"].map((name) => ({
      profileId: name,
      name,
      isDefault: false,
    })),
    projects: [],
    workspaces: [],
  } as Partial<CommandContext> as CommandContext;
  render(
    <CommandPalette open onOpenChange={() => undefined} context={context} />,
  );
}

it("keeps the chosen command in sight and runs that one", async () => {
  open();
  const user = userEvent.setup();
  await user.type(screen.getByRole("textbox"), "profile");
  await user.keyboard("{ArrowDown}{ArrowDown}");
  expect(shown.at(-1)).toBe("New terminal: PowerShell");
  await user.keyboard("{Enter}");
  expect(newTerminal).toHaveBeenCalledExactlyOnceWith("PowerShell");
});

it("says why nothing happens to a terminal behind Jira", async () => {
  const info = vi.spyOn(toast, "info");
  open();
  const user = userEvent.setup();
  // Its keyword, which is the same in both languages.
  await user.type(screen.getByRole("textbox"), "suspend");
  act(() => useUiStore.setState({ jira: {} }));
  await user.keyboard("{Enter}");
  expect(stopTerminal).not.toHaveBeenCalled();
  expect(info).toHaveBeenLastCalledWith(
    "Close Jira first: the terminals are behind it.",
  );
  await act(() => i18n.changeLanguage("tr"));
  await user.keyboard("{Enter}");
  expect(info).toHaveBeenLastCalledWith(
    "Önce Jira'yı kapatın: terminaller onun arkasında.",
  );
  await act(() => i18n.changeLanguage("en"));

  // One that is looked at is in front of Jira.
  act(() => useUiStore.setState({ previewed: "t1" }));
  await user.keyboard("{Enter}");
  expect(stopTerminal).toHaveBeenCalledOnce();
  act(() => useUiStore.setState({ jira: null, previewed: null }));
  await user.keyboard("{Enter}");
  expect(stopTerminal).toHaveBeenCalledTimes(2);
  expect(info).toHaveBeenCalledTimes(2);
  info.mockRestore();
});

it("keeps an Enter that still is held down from what it opened", async () => {
  open();
  const user = userEvent.setup();
  await user.type(screen.getByRole("textbox"), "powershell");
  await user.keyboard("{Enter>}");
  expect(newTerminal).toHaveBeenCalledOnce();
  const held = { key: "Enter", code: "Enter", repeat: true };
  expect(fireEvent.keyDown(document.body, held)).toBe(false);
  await user.keyboard("{/Enter}");
  expect(fireEvent.keyDown(document.body, { ...held, repeat: false })).toBe(true);
});

it("is not taken along by the list moving under a pointer that rests", async () => {
  open();
  const user = userEvent.setup();
  await user.type(screen.getByRole("textbox"), "profile");
  const row = screen.getByRole("button", { name: "New terminal: PowerShell" });
  const move = (movementY: number) => {
    const event = new MouseEvent("mousemove", { bubbles: true });
    Object.defineProperty(event, "movementY", { value: movementY });
    act(() => void row.dispatchEvent(event));
  };
  // What browsers tell when the list scrolls, without a move.
  act(() => {
    row.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
  });
  move(0);
  await user.keyboard("{Enter}");
  expect(newTerminal).toHaveBeenLastCalledWith("Ubuntu");
  move(3);
  await user.keyboard("{Enter}");
  expect(newTerminal).toHaveBeenLastCalledWith("PowerShell");
});
