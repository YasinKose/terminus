import { EditorView } from "@codemirror/view";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { useMemo, useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CommandContext } from "@/features/command-palette/commandRegistry";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { useOverlays } from "@/components/ui/overlay-mark";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
} from "@/components/ui/select";
import { TooltipProvider } from "@/components/ui/tooltip";
import { EditorArea } from "@/features/editor/EditorArea";
import {
  resetEditorForTests,
  useEditorStore,
} from "@/features/editor/editorStore";
import { useProjectStore } from "@/features/projects/projectStore";
import type { EditorApi } from "@/lib/tauri/editor";
import { dropHeldKey } from "@/lib/utils/dropHeldKey";
import * as detection from "@/platform/detection";
import { ShortcutHost } from "./ShortcutHost";
import {
  DEFAULT_SHORTCUTS,
  defaultShortcutsForPlatform,
} from "./shortcutModel";
import { useSettingsStore } from "./settingsStore";

const toggleJira = vi.fn();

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
      toggleEditor: () => setLastCommand((before) => `${before} editor`),
      toggleJira,
      openPalette: () => setLastCommand("palette"),
      newWorkspace: () => undefined,
      newTerminal: () => undefined,
      newTerminalChoices: [],
      splitHorizontal: () => setLastCommand("horizontal"),
      splitVertical: () => setLastCommand("vertical"),
      closePane: () => setLastCommand((before) => `${before} close`.trim()),
      stopTerminal: () => undefined,
      stopWorkspace: () => undefined,
      continueTerminal: () => undefined,
      hidePane: () => undefined,
      toggleWaiting: () => undefined,
      answerQuestions: () => undefined,
      nextWaiting: () => undefined,
      previousTerminal: () => undefined,
      findInTerminal: () => setLastCommand("find"),
      findInTerminals: () => undefined,
      askForTerminal: () => undefined,
      goToCommand: (direction) =>
        setLastCommand((before) => `${before} ${direction}`),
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

  it.each([
    ["e", "KeyE", {}],
    ["w", "KeyW", {}],
    ["k", "KeyK", {}],
    ["ArrowDown", "ArrowDown", { shiftKey: true }],
  ])("types no %s when Command is let go before it", (key, code, more) => {
    render(<ShortcutHarness />);
    const input = screen.getByRole("textbox", { name: "Terminal input" });
    const seen = vi.fn();
    input.addEventListener("keydown", seen);
    const press = { key, code };
    fireEvent.keyDown(window, { ...press, metaKey: true, ...more });
    const command = screen.getByLabelText("Last command").textContent;
    expect(command).not.toBe("none");
    for (const rest of [more, {}, {}]) {
      const held = { ...press, ...rest, repeat: true };
      expect(fireEvent.keyDown(input, held)).toBe(false);
    }
    expect(seen).not.toHaveBeenCalled();
    expect(screen.getByLabelText("Last command")).toHaveTextContent(command!);

    // Pressed again it is theirs, however long.
    for (const repeat of [false, true, true]) {
      expect(fireEvent.keyDown(input, { ...press, repeat })).toBe(true);
    }
    expect(seen).toHaveBeenCalledTimes(3);
  });

  it("goes on through the commands for as long as all its keys are held", () => {
    render(<ShortcutHarness />);
    const next = { key: "ArrowDown", metaKey: true, shiftKey: true };
    fireEvent.keyDown(window, next);
    fireEvent.keyDown(window, { ...next, repeat: true });
    expect(screen.getByLabelText("Last command")).toHaveTextContent(
      "none next next",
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

describe("in the fields of Jira", () => {
  const command = () => screen.getByLabelText("Last command").textContent;
  const field = () => screen.getByRole("textbox", { name: "Search issues" });
  /** Gives whether nobody kept the key from the browser. */
  const press = (key: string, more: Partial<KeyboardEventInit> = {}) =>
    fireEvent.keyDown(field(), { key, metaKey: true, ...more });

  function on(platform: detection.DesktopPlatform) {
    vi.spyOn(detection, "detectDesktopPlatform").mockReturnValue(platform);
    act(() =>
      useSettingsStore.setState({
        shortcuts: defaultShortcutsForPlatform(platform),
        shortcutRecording: false,
      }),
    );
  }

  beforeEach(() => {
    on("macos");
    toggleJira.mockClear();
    render(
      <>
        <ShortcutHarness />
        <div data-jira-area>
          <input aria-label="Search issues" />
        </div>
        <input aria-label="Name of a branch" />
      </>,
    );
  });
  afterEach(() => {
    act(() =>
      useOverlays.setState({ open: 0, isNavigating: false, from: null }),
    );
    vi.restoreAllMocks();
  });

  describe.each([
    ["macos", { metaKey: true }, { open: "j", close: "w" }],
    [
      "linux",
      { metaKey: false, ctrlKey: true, shiftKey: true },
      { open: "O", close: "W" },
    ],
  ] as const)("on %s", (platform, held, { open, close }) => {
    beforeEach(() => on(platform));

    it("opens and closes it once for one press, however long it is held", () => {
      expect(press(open, held)).toBe(false);
      for (const _again of [1, 2]) {
        expect(press(open, { ...held, repeat: true })).toBe(false);
      }
      expect(toggleJira).toHaveBeenCalledTimes(1);
      expect(press(open, held)).toBe(false);
      expect(toggleJira).toHaveBeenCalledTimes(2);
    });

    it("closes a pane, which is Jira then, and leaves all else to the field", () => {
      const { closePane, toggleJira: jira } = useSettingsStore.getState().shortcuts;
      const others = ["k", "d", "e", "b", "n", "p", "t"].map((key) =>
        "shiftKey" in held ? key.toUpperCase() : key,
      );
      for (const key of others) expect(press(key, held)).toBe(true);
      expect(command()).toBe("none");
      expect([jira.key, closePane.key]).toEqual([open, close].map((k) => k.toLowerCase()));
      expect(press(close, held)).toBe(false);
      expect(command()).toBe("none close");
    });
  });

  it("goes by the keys that the user has chosen", () => {
    const own = { ...DEFAULT_SHORTCUTS.toggleJira, key: "o", shift: true };
    act(() =>
      useSettingsStore.setState({
        shortcuts: { ...DEFAULT_SHORTCUTS, toggleJira: own },
      }),
    );
    expect(press("j")).toBe(true);
    expect(press("O", { shiftKey: true })).toBe(false);
    expect(toggleJira).toHaveBeenCalledTimes(1);
  });

  it.each(["x", "ArrowLeft", "Backspace", "Delete", "Home", "End", "Enter"])(
    "leaves %s to the field, whatever the user gave it to",
    (key) => {
      const chord = { ...DEFAULT_SHORTCUTS.closePane, key: key.toLowerCase() };
      for (const id of ["closePane", "toggleJira"] as const) {
        act(() =>
          useSettingsStore.setState({
            shortcuts: { ...DEFAULT_SHORTCUTS, [id]: chord },
          }),
        );
        expect(press(key)).toBe(true);
      }
      expect(command()).toBe("none");
      expect(toggleJira).not.toHaveBeenCalled();
    },
  );

  it("does nothing behind a dialog, nor while keys are chosen", () => {
    act(() => useOverlays.setState({ open: 1 }));
    expect(press("j")).toBe(false);
    expect(press("w")).toBe(false);
    act(() => useOverlays.setState({ open: 0 }));
    act(() => useSettingsStore.setState({ shortcutRecording: true }));
    expect(press("j")).toBe(true);
    expect(press("w")).toBe(true);
    expect(command()).toBe("none");
    expect(toggleJira).not.toHaveBeenCalled();
  });

  it("leaves everything to a field that is somewhere else", () => {
    const branch = screen.getByRole("textbox", { name: "Name of a branch" });
    for (const key of ["j", "w"]) {
      expect(fireEvent.keyDown(branch, { key, metaKey: true })).toBe(true);
    }
    expect(command()).toBe("none");
    expect(toggleJira).not.toHaveBeenCalled();
  });
});

describe("in the editor", () => {
  const write = vi.fn<EditorApi["write"]>();
  const command = () => screen.getByLabelText("Last command").textContent;
  const code = () => document.querySelector<HTMLElement>(".cm-content")!;
  const terminal = () => screen.getByRole("textbox", { name: "Terminal input" });
  /** Gives whether nobody kept the key from the browser. */
  const press = (
    target: Element,
    key: string,
    modifiers: Partial<KeyboardEventInit> = {},
  ) => fireEvent.keyDown(target, { key, ...modifiers });

  function on(platform: detection.DesktopPlatform) {
    vi.spyOn(detection, "detectDesktopPlatform").mockReturnValue(platform);
    act(() =>
      useSettingsStore.setState({
        shortcuts: defaultShortcutsForPlatform(platform),
      }),
    );
  }

  beforeEach(async () => {
    // jsdom knows nothing of it, and a browser takes the code for a field.
    Object.defineProperty(HTMLElement.prototype, "isContentEditable", {
      configurable: true,
      get(this: HTMLElement) {
        return this.closest("[contenteditable=true]") !== null;
      },
    });
    resetEditorForTests();
    write.mockReset();
    useProjectStore.setState({ activeProjectId: "shop" });
    useEditorStore.getState().setApi({
      read: async (_, path) => ({
        path,
        text: "some text\n",
        version: "v1",
        stamp: "s1",
        lineEnding: "lf",
        hasBom: false,
        byteSize: 10,
        readOnly: null,
      }),
      write,
    } as Partial<EditorApi> as EditorApi);
    await useEditorStore
      .getState()
      .openFile({ projectId: "shop", root: "/shop" }, "a.ts");
    render(
      <TooltipProvider>
        <ShortcutHarness />
        <EditorArea projectId="shop" sessionId={null} />
        <input aria-label="Name of a branch" />
      </TooltipProvider>,
    );
    expect(code().isContentEditable).toBe(true);
  });

  afterEach(() => {
    Reflect.deleteProperty(HTMLElement.prototype, "isContentEditable");
    vi.restoreAllMocks();
    useProjectStore.setState({ activeProjectId: null });
  });

  it("leaves the keys of the code to it", () => {
    on("macos");
    const seen = vi.fn();
    code().addEventListener("keydown", seen);
    for (const key of ["f", "d", "[", "]"]) {
      expect(press(code(), key, { metaKey: true })).toBe(true);
    }
    // The one that would hide the list on the left.
    press(code(), "z", { metaKey: true, shiftKey: true });
    expect(seen).toHaveBeenCalledTimes(5);
    expect(command()).toBe("none");
  });

  it("searches in the code, and in its own fields as well", () => {
    on("linux");
    const { shortcuts } = useSettingsStore.getState();
    const find = { ...shortcuts.commandPalette, key: "f", shift: false };
    act(() =>
      useSettingsStore.setState({
        shortcuts: { ...shortcuts, findInTerminal: find },
      }),
    );
    press(code(), "f", { ctrlKey: true });
    const field = screen.getByRole("textbox", { name: "Find" });
    press(field, "f", { ctrlKey: true });
    expect(command()).toBe("none");
    press(field, "P", { ctrlKey: true, shiftKey: true });
    expect(command()).toBe("palette");
  });

  it("runs every other shortcut from the code, and tells it nothing", () => {
    on("macos");
    const seen = vi.fn();
    code().addEventListener("keydown", seen);
    expect(press(code(), "k", { metaKey: true })).toBe(false);
    expect(command()).toBe("palette");
    expect(press(code(), "d", { metaKey: true, shiftKey: true })).toBe(false);
    expect(command()).toBe("vertical");
    expect(press(code(), "w", { metaKey: true })).toBe(false);
    expect(press(code(), "w", { metaKey: true, repeat: true })).toBe(false);
    expect(command()).toBe("vertical close");
    expect(seen).not.toHaveBeenCalled();
  });

  it("types in the code", () => {
    on("macos");
    for (const key of ["a", "Enter", "Tab"]) press(code(), key);
    expect(command()).toBe("none");
  });

  it("runs all shortcuts beside the code", () => {
    on("macos");
    const tab = screen.getByRole("tab", { name: "a.ts" });
    expect(press(tab, "d", { metaKey: true })).toBe(false);
    expect(command()).toBe("horizontal");
    expect(press(tab, "f", { metaKey: true })).toBe(false);
    expect(command()).toBe("find");
  });

  it("leaves everything to a field that is somewhere else", () => {
    on("macos");
    const field = screen.getByRole("textbox", { name: "Name of a branch" });
    for (const key of ["k", "w", "d", "e"]) {
      expect(press(field, key, { metaKey: true })).toBe(true);
    }
    expect(command()).toBe("none");
  });

  it("opens and closes once for one press, however long it is held", () => {
    on("macos");
    expect(press(code(), "e", { metaKey: true })).toBe(false);
    expect(press(code(), "e", { metaKey: true, repeat: true })).toBe(false);
    expect(press(terminal(), "e", { metaKey: true, repeat: true })).toBe(false);
    expect(command()).toBe("none editor");
  });

  it.each(["macos", "linux"] as const)(
    "saves nothing with a key that is for the shell, on %s",
    async (platform) => {
      on(platform);
      const view = EditorView.findFromDOM(code())!;
      act(() => view.dispatch({ changes: { from: 0, insert: "x" } }));
      const shell = vi.fn();
      terminal().addEventListener("keydown", shell);
      terminal().focus();
      expect(press(terminal(), "s", { ctrlKey: true })).toBe(true);
      expect(shell).toHaveBeenCalledOnce();
      expect(command()).toBe("none");
      await act(async () => undefined);
      expect(write).not.toHaveBeenCalled();
      expect(screen.getByRole("tab", { name: "a.ts, not saved" })).toBeVisible();
    },
  );
});
