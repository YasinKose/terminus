import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { OverlayMark, useOverlays } from "@/components/ui/overlay-mark";
import { createTerminalLeaf } from "@/features/panes/model";
import { useProjectStore } from "@/features/projects/projectStore";
import { useSettingsStore } from "@/features/settings/settingsStore";
import { DEFAULT_SHORTCUTS } from "@/features/settings/shortcutModel";
import { useTerminalStore } from "@/features/terminal/terminalStore";
import { useUiStore } from "@/features/ui/uiStore";
import { useWorkspaceStore } from "@/features/workspaces/workspaceStore";
import * as detection from "@/platform/detection";
import {
  noteUse,
  recentTerminals,
  resetRecentTerminalsForTests,
} from "./recentTerminals";
import { TerminalSwitcher } from "./TerminalSwitcher";
import { PREVIEW_MS, SHOWN_AFTER_MS } from "./useTerminalSwitcher";

const openTerminal = vi.hoisted(() => vi.fn(async (_id: string) => undefined));
vi.mock("@/features/notifications/openTerminal", () => ({ openTerminal }));

const ui = () => useUiStore.getState();
const wait = (ms: number) => act(() => vi.advanceTimersByTime(ms));
const held = { ctrlKey: true };
const tab = (more = {}) =>
  fireEvent.keyDown(document.activeElement ?? window, {
    key: "Tab",
    ...held,
    ...more,
  });
const press = (key: string, more = {}) =>
  fireEvent.keyDown(window, { key, ...held, ...more });
const letGo = () => fireEvent.keyUp(window, { key: "Control" });
const names = () =>
  screen.queryAllByRole("option").map((row) => row.children[1]?.textContent);
const selected = () =>
  screen.queryByRole("option", { selected: true })?.textContent ?? null;

beforeEach(() => {
  vi.useFakeTimers();
  openTerminal.mockClear();
  resetRecentTerminalsForTests();
  useProjectStore.setState({ projects: [], activeProjectId: "shop" });
  useSettingsStore.setState({
    shortcuts: { ...DEFAULT_SHORTCUTS },
    shortcutRecording: false,
  });
  useWorkspaceStore.setState({
    activeWorkspaceId: "w-a",
    workspaces: ["a", "b", "c", "d"].map((id, position) => ({
      id: `w-${id}`,
      projectId: "shop",
      name: `${id} area`,
      rootJson: JSON.stringify(createTerminalLeaf(id, { titleOverride: id })),
      activePaneId: id,
      position,
      createdAt: 0,
      updatedAt: 0,
      initialized: true,
    })),
  });
  useTerminalStore.setState({ sessions: {} });
  const { ensureSession } = useTerminalStore.getState();
  for (const id of ["a", "b", "c"]) ensureSession(id, "shop");
  noteUse("c");
  noteUse("a");
  useUiStore.setState({ previewed: null, finderOpen: false });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  useOverlays.setState({ isNavigating: false, open: 0 });
  useTerminalStore.setState({ sessions: {} });
});

it("goes to the terminal used last with a short press, and draws nothing", () => {
  render(<TerminalSwitcher />);
  tab();
  expect(useOverlays.getState().isNavigating).toBe(true);
  expect(names()).toEqual([]);
  letGo();
  expect(openTerminal).toHaveBeenCalledExactlyOnceWith("c");
  expect(useOverlays.getState().isNavigating).toBe(false);
  expect(ui().previewed).toBe("c");
});

it("goes back and forth between two", () => {
  render(<TerminalSwitcher />);
  tab();
  letGo();
  useWorkspaceStore.setState({ activeWorkspaceId: "w-c" });
  act(() => ui().setPreviewed(null));
  tab();
  letGo();
  expect(openTerminal).toHaveBeenLastCalledWith("a");
});

it("lists them while the keys are held, those used last on top", () => {
  render(<TerminalSwitcher />);
  tab();
  wait(SHOWN_AFTER_MS);
  expect(names()).toEqual(["a", "c", "b", "d"]);
  expect(selected()).toContain("c");
  expect(ui().previewed).toBeNull();
  wait(PREVIEW_MS);
  expect(ui().previewed).toBe("c");

  tab();
  expect(selected()).toContain("b");
  press("ArrowDown");
  expect(selected()).toContain("d");
  tab();
  expect(selected()).toContain("a");
  tab({ shiftKey: true });
  expect(selected()).toContain("d");
  // Letting Shift go is not letting go.
  fireEvent.keyUp(window, { key: "Shift", ...held });
  expect(openTerminal).not.toHaveBeenCalled();
  press("ArrowUp");
  letGo();
  expect(openTerminal).toHaveBeenCalledExactlyOnceWith("b");
  expect(names()).toEqual([]);
});

it("does not start a terminal with a short press", () => {
  act(() => {
    const { a } = useTerminalStore.getState().sessions;
    useTerminalStore.setState({ sessions: { a: a! } });
  });
  render(<TerminalSwitcher />);
  tab();
  letGo();
  expect(openTerminal).toHaveBeenCalledExactlyOnceWith("a");
});

it("leaves the keys that the code owns to it, whatever they were changed to", () => {
  vi.spyOn(detection, "detectDesktopPlatform").mockReturnValue("macos");
  const goBy = (key: string) => {
    const chord = { key, meta: true, ctrl: false, alt: false, shift: false };
    act(() =>
      useSettingsStore.setState({
        shortcuts: { ...DEFAULT_SHORTCUTS, switchTerminal: chord },
      }),
    );
  };
  render(
    <>
      <div data-editor-code>
        <textarea aria-label="code" />
      </div>
      <textarea aria-label="terminal" />
      <TerminalSwitcher />
    </>,
  );
  const code = screen.getByLabelText("code");
  const terminal = screen.getByLabelText("terminal");
  /** Gives whether the key was left alone. */
  const down = (target: Element, key: string, shiftKey = false) =>
    fireEvent.keyDown(target, { key, metaKey: true, shiftKey });
  const isGoing = () => useOverlays.getState().isNavigating;
  const end = () => fireEvent.keyUp(window, { key: "Meta" });

  goBy("g");
  // The next match, and the one before.
  for (const isBack of [false, true]) {
    expect(down(code, "g", isBack)).toBe(true);
    expect(isGoing()).toBe(false);
  }
  expect(down(terminal, "g")).toBe(false);
  expect(isGoing()).toBe(true);
  // It has begun: the code gets nothing of it.
  expect(down(code, "g")).toBe(false);
  end();
  act(() => ui().setPreviewed(null));

  // The code has D, but not with Shift.
  goBy("d");
  expect(down(code, "d")).toBe(true);
  expect(isGoing()).toBe(false);
  expect(down(code, "D", true)).toBe(false);
  expect(isGoing()).toBe(true);
  end();
  vi.restoreAllMocks();
});

it("takes Escape for a no, and gives the keyboard back", () => {
  render(
    <>
      <textarea aria-label="Message" />
      <TerminalSwitcher />
    </>,
  );
  const field = screen.getByLabelText("Message");
  field.focus();
  tab();
  wait(SHOWN_AFTER_MS);
  wait(PREVIEW_MS);
  expect(ui().previewed).toBe("c");
  field.blur();

  const terminal = vi.fn();
  document.body.addEventListener("keydown", terminal);
  press("Escape");
  expect(ui().previewed).toBeNull();
  expect(names()).toEqual([]);
  // Still held down: neither opens it again nor reaches a program.
  tab();
  press("c");
  expect(names()).toEqual([]);
  letGo();
  fireEvent.keyDown(document.body, { key: "Escape", repeat: true });
  expect(terminal).not.toHaveBeenCalled();
  document.body.removeEventListener("keydown", terminal);

  wait(0);
  expect(field).toHaveFocus();
  expect(openTerminal).not.toHaveBeenCalled();
});

it("gives the keyboard back to who had it last, when nobody did", () => {
  render(
    <>
      <textarea aria-label="Message" />
      <TerminalSwitcher />
    </>,
  );
  const field = screen.getByLabelText("Message");
  field.focus();
  field.blur();
  tab();
  press("Escape");
  letGo();
  wait(0);
  expect(field).toHaveFocus();
});

it("keeps every other key from the terminal, also the one that is still held", () => {
  const terminal = vi.fn();
  render(<TerminalSwitcher />);
  document.body.addEventListener("keydown", terminal);
  tab();
  const enter = { key: "Enter", code: "Enter" };
  fireEvent.keyDown(document.body, { ...enter, ...held });
  fireEvent.keyDown(document.body, { key: "!", code: "Digit1", ...held });
  letGo();
  fireEvent.keyDown(document.body, { key: "Tab", repeat: true });
  fireEvent.keyDown(document.body, { ...enter, repeat: true });
  fireEvent.keyDown(document.body, { key: "1", code: "Digit1", repeat: true });
  expect(terminal).not.toHaveBeenCalled();
  // Pressed again, it is theirs.
  fireEvent.keyUp(document.body, { key: "Tab" });
  fireEvent.keyDown(document.body, { key: "Tab" });
  fireEvent.keyDown(document.body, enter);
  fireEvent.keyDown(document.body, { ...enter, repeat: true });
  expect(terminal).toHaveBeenCalledTimes(3);
  document.body.removeEventListener("keydown", terminal);
});

it("notices keys that were let go out of its sight", () => {
  render(<TerminalSwitcher />);
  tab();
  fireEvent.keyDown(window, { key: "x" });
  expect(openTerminal).toHaveBeenCalledExactlyOnceWith("c");
});

it("takes Escape for a no, also when it missed that the keys were let go", () => {
  render(<TerminalSwitcher />);
  tab();
  wait(SHOWN_AFTER_MS);
  fireEvent.keyDown(window, { key: "Escape" });
  expect(useOverlays.getState().isNavigating).toBe(false);
  expect(openTerminal).not.toHaveBeenCalled();
});

it("remembers where the user was, not what they looked at on the way", () => {
  render(<TerminalSwitcher />);
  tab();
  wait(SHOWN_AFTER_MS);
  wait(PREVIEW_MS);
  expect(ui().previewed).toBe("c");
  tab();
  letGo();
  expect(openTerminal).toHaveBeenLastCalledWith("b");
  expect(recentTerminals().slice(0, 2)).toEqual(["b", "a"]);
});

it("goes backwards with Shift, which can make another key of it", () => {
  const one = { key: "1", meta: false, ctrl: true, alt: false, shift: false };
  useSettingsStore.setState({
    shortcuts: { ...DEFAULT_SHORTCUTS, switchTerminal: one },
  });
  render(<TerminalSwitcher />);
  press("1", { code: "Digit1" });
  press("!", { code: "Digit1", shiftKey: true });
  expect(selected()).toContain("a");
});

it("reads out what is selected, and how it goes there", () => {
  render(<TerminalSwitcher />);
  const spoken = screen.getByRole("status");
  expect(spoken).toBeEmptyDOMElement();
  tab();
  wait(SHOWN_AFTER_MS);
  expect(screen.getByRole("status")).toBe(spoken);
  expect(spoken).toHaveTextContent("c, Quiet, c area, 2/4");
});

it("gives up when the window or a dialog takes over", () => {
  render(<TerminalSwitcher />);
  tab();
  fireEvent.blur(window);
  letGo();
  tab();
  const dialog = render(<OverlayMark />);
  letGo();
  // Behind a dialog it does not open at all.
  tab();
  expect(useOverlays.getState().isNavigating).toBe(false);
  dialog.unmount();
  expect(openTerminal).not.toHaveBeenCalled();
});

it("ends when a notification takes the user elsewhere", () => {
  render(<TerminalSwitcher />);
  tab();
  act(() => useOverlays.setState({ isNavigating: false }));
  letGo();
  expect(openTerminal).not.toHaveBeenCalled();
});

it("opens a row that is clicked, also with Control held down", () => {
  render(<TerminalSwitcher />);
  tab();
  wait(SHOWN_AFTER_MS);
  const row = screen.getAllByRole("option")[2]!;
  // Only passing over it selects nothing.
  fireEvent.pointerMove(row, held);
  expect(selected()).toContain("c");
  fireEvent.pointerDown(row, held);
  expect(fireEvent.contextMenu(row, held)).toBe(false);
  expect(selected()).toContain("b");
  fireEvent.pointerUp(row, held);
  expect(openTerminal).toHaveBeenCalledExactlyOnceWith("b");
});

it("gives up with a click beside the list", () => {
  const { container } = render(<TerminalSwitcher />);
  tab();
  wait(SHOWN_AFTER_MS);
  const beside = container.querySelector("[data-terminal-switcher]")!;
  fireEvent.pointerDown(beside, held);
  expect(names()).toEqual([]);
  expect(fireEvent.contextMenu(beside, held)).toBe(false);
  fireEvent.pointerUp(beside, held);
  expect(useOverlays.getState().isNavigating).toBe(false);
  letGo();
  expect(openTerminal).not.toHaveBeenCalled();
});

it("leaves out a terminal that is closed while the list stands", () => {
  render(<TerminalSwitcher />);
  tab();
  wait(SHOWN_AFTER_MS);
  act(() =>
    useWorkspaceStore.setState(({ workspaces }) => ({
      workspaces: workspaces.filter(({ id }) => id !== "w-c"),
    })),
  );
  expect(names()).toEqual(["a", "b", "d"]);
  letGo();
  expect(openTerminal).not.toHaveBeenCalled();
});

it("does nothing with a single terminal, and keeps the key from it", () => {
  useWorkspaceStore.setState(({ workspaces }) => ({
    workspaces: workspaces.slice(0, 1),
  }));
  render(<TerminalSwitcher />);
  expect(tab()).toBe(false);
  letGo();
  expect(openTerminal).not.toHaveBeenCalled();
});

it("follows the keys that the user chose, and lets them be recorded", () => {
  const alt = { key: "tab", meta: false, ctrl: false, alt: true, shift: false };
  useSettingsStore.setState({
    shortcuts: { ...DEFAULT_SHORTCUTS, switchTerminal: alt },
    shortcutRecording: true,
  });
  render(<TerminalSwitcher />);
  const keys = { key: "Tab", altKey: true };
  expect(fireEvent.keyDown(window, keys)).toBe(true);
  act(() => useSettingsStore.setState({ shortcutRecording: false }));
  expect(tab()).toBe(true);
  fireEvent.keyDown(window, keys);
  fireEvent.keyUp(window, { key: "Alt" });
  expect(openTerminal).toHaveBeenCalledExactlyOnceWith("c");
});
