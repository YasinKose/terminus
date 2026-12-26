import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { useMemo, useState } from "react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { CommandContext } from "@/features/command-palette/commandRegistry";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { useOverlays } from "@/components/ui/overlay-mark";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
} from "@/components/ui/select";
import { dropHeldKey } from "@/lib/utils/dropHeldKey";
import { ShortcutHost } from "./ShortcutHost";
import { DEFAULT_SHORTCUTS } from "./shortcutModel";
import { useSettingsStore } from "./settingsStore";

function ShortcutHarness() {
  const [lastCommand, setLastCommand] = useState("none");
  const context = useMemo<CommandContext>(
    () => ({
      openSettings: () => undefined,
      toggleSidebar: () => undefined,
      toggleFocus: () => setLastCommand("focus"),
      toggleZen: () => setLastCommand("zen"),
      toggleGitPanel: () => undefined,
      toggleSnippetsPanel: () => undefined,
      toggleTasksPanel: () => undefined,
      toggleTmuxPanel: () => undefined,
      openPalette: () => undefined,
      newWorkspace: () => undefined,
      newTerminal: () => undefined,
      newTerminalChoices: [],
      splitHorizontal: () => setLastCommand("horizontal"),
      splitVertical: () => setLastCommand("vertical"),
      closePane: () => setLastCommand((before) => `${before} close`.trim()),
      stopTerminal: () => undefined,
      continueTerminal: () => undefined,
      hidePane: () => undefined,
      toggleWaiting: () => undefined,
      answerQuestions: () => undefined,
      nextWaiting: () => undefined,
      previousTerminal: () => undefined,
      findInTerminal: () => undefined,
      findInTerminals: () => undefined,
      askForTerminal: () => undefined,
      goToCommand: (direction) => setLastCommand(direction),
      focusNeighborPane: () => undefined,
      nextWorkspace: () => undefined,
      prevWorkspace: () => undefined,
      selectProject: () => undefined,
      selectWorkspace: () => undefined,
      projects: [],
      workspaces: [],
      activeProjectId: "project-1",
    }),
    [],
  );

  return (
    <>
      <ShortcutHost context={context} />
      <div className="xterm">
        <textarea
          aria-label="Terminal input"
          className="xterm-helper-textarea"
        />
      </div>
      <output aria-label="Last command">{lastCommand}</output>
    </>
  );
}

describe("ShortcutHost", () => {
  beforeEach(() => {
    useSettingsStore.setState({
      shortcuts: { ...DEFAULT_SHORTCUTS },
      shortcutRecording: false,
    });
  });

  afterEach(() => {
    cleanup();
  });

  it("handles a configured split shortcut while the terminal has focus", () => {
    useSettingsStore.setState((state) => ({
      shortcuts: {
        ...state.shortcuts,
        splitHorizontal: {
          key: "d",
          meta: true,
          ctrl: false,
          alt: false,
          shift: false,
        },
      },
    }));
    render(<ShortcutHarness />);

    fireEvent.keyDown(screen.getByRole("textbox", { name: "Terminal input" }), {
      key: "d",
      metaKey: true,
    });

    expect(screen.getByRole("status", { name: "Last command" })).toHaveTextContent(
      "horizontal",
    );
  });

  it("leaves out a key that is still held down since it did something else", () => {
    render(<ShortcutHarness />);
    const field = screen.getByRole("textbox", { name: "Terminal input" });
    const command = screen.getByRole("status", { name: "Last command" });
    const keys = { key: "d", code: "KeyD", metaKey: true };
    dropHeldKey(keys);
    fireEvent.keyDown(field, { ...keys, repeat: true });
    expect(command).toHaveTextContent("none");
    fireEvent.keyDown(field, keys);
    expect(command).toHaveTextContent("horizontal");
  });

  it("closes one terminal for one press, however long it is held", () => {
    render(<ShortcutHarness />);
    const input = screen.getByRole("textbox", { name: "Terminal input" });
    const before = screen.getByLabelText("Last command").textContent;
    const press = { key: "w", metaKey: true };
    fireEvent.keyDown(input, press);
    // Still kept from the system, which would close the window.
    expect(fireEvent.keyDown(input, { ...press, repeat: true })).toBe(false);
    expect(screen.getByLabelText("Last command")).toHaveTextContent(
      `${before} close`.trim(),
    );
    expect(screen.getByLabelText("Last command")).not.toHaveTextContent(
      "close close",
    );
  });

  it("uses Command+D as the default horizontal split shortcut", () => {
    render(<ShortcutHarness />);

    fireEvent.keyDown(screen.getByRole("textbox", { name: "Terminal input" }), {
      key: "d",
      metaKey: true,
    });

    expect(screen.getByRole("status", { name: "Last command" })).toHaveTextContent(
      "horizontal",
    );
  });

  it("uses Command+Shift+D as the default vertical split shortcut", () => {
    render(<ShortcutHarness />);

    fireEvent.keyDown(screen.getByRole("textbox", { name: "Terminal input" }), {
      key: "d",
      metaKey: true,
      shiftKey: true,
    });

    expect(screen.getByRole("status", { name: "Last command" })).toHaveTextContent(
      "vertical",
    );
  });

  it("does nothing behind an open dialog, and keeps the key from the system", () => {
    render(<ShortcutHarness />);
    const press = () =>
      fireEvent.keyDown(screen.getByRole("textbox", { name: "Terminal input" }), {
        key: "d",
        metaKey: true,
      });
    const dialog = render(
      <Dialog open>
        <DialogContent>
          <DialogTitle>Close?</DialogTitle>
        </DialogContent>
      </Dialog>,
    );
    const command = () =>
      screen.getByRole("status", { name: "Last command", hidden: true });
    expect(
      fireEvent.keyDown(document.body, { key: "d", metaKey: true }),
    ).toBe(false);
    expect(command()).toHaveTextContent("none");
    dialog.unmount();
    press();
    expect(command()).toHaveTextContent("horizontal");
  });

  it("counts a list of choices as open only while it is", () => {
    render(
      <Select>
        <SelectTrigger aria-label="Branch" />
        <SelectContent>
          <SelectItem value="main">main</SelectItem>
        </SelectContent>
      </Select>,
    );
    expect(useOverlays.getState().open).toBe(0);
    fireEvent.keyDown(screen.getByRole("combobox"), { key: "Enter" });
    expect(screen.getByRole("listbox")).toBeVisible();
    expect(useOverlays.getState().open).toBe(1);
    fireEvent.keyDown(screen.getByRole("listbox"), { key: "Escape" });
    expect(useOverlays.getState().open).toBe(0);
  });

  it("leaves Control+D to the shell as end of input", () => {
    render(<ShortcutHarness />);

    const notPrevented = fireEvent.keyDown(
      screen.getByRole("textbox", { name: "Terminal input" }),
      { key: "d", ctrlKey: true },
    );

    expect(notPrevented).toBe(true);
    expect(
      screen.getByRole("status", { name: "Last command" }),
    ).not.toHaveTextContent("horizontal");
  });

  it("leaves the keys that go through the terminals to their list", () => {
    render(<ShortcutHarness />);
    const passed = fireEvent.keyDown(window, { key: "Tab", ctrlKey: true });
    expect(passed).toBe(true);
  });

  it("does nothing while the user goes through the terminals", () => {
    render(<ShortcutHarness />);
    const next = { key: "ArrowDown", metaKey: true, shiftKey: true };
    act(() => useOverlays.setState({ isNavigating: true }));
    fireEvent.keyDown(window, next);
    expect(screen.getByLabelText("Last command")).toHaveTextContent("none");
    act(() => useOverlays.setState({ isNavigating: false }));
    fireEvent.keyDown(window, next);
    expect(screen.getByLabelText("Last command")).toHaveTextContent("next");
  });

  it("dispatches pane focus for Meta+Shift+F (default toggleFocus chord)", () => {
    render(<ShortcutHarness />);

    fireEvent.keyDown(screen.getByRole("textbox", { name: "Terminal input" }), {
      key: "f",
      metaKey: true,
      shiftKey: true,
    });

    expect(
      screen.getByRole("status", { name: "Last command" }),
    ).toHaveTextContent("focus");
  });

  it("dispatches zen mode for Meta+Shift+Z (default toggleZen chord)", () => {
    render(<ShortcutHarness />);

    fireEvent.keyDown(screen.getByRole("textbox", { name: "Terminal input" }), {
      key: "z",
      metaKey: true,
      shiftKey: true,
    });

    expect(
      screen.getByRole("status", { name: "Last command" }),
    ).toHaveTextContent("zen");
  });
});
