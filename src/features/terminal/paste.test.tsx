import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useUiStore } from "@/features/ui/uiStore";
import * as liveSession from "./liveSession";
import type { LiveSession } from "./liveSession";
import { pasteClipboard, pasteText } from "./paste";
import { PasteQuestion } from "./PasteQuestion";
import {
  getDefaultTerminalRuntimeRegistry,
  resetDefaultTerminalRuntimeRegistryForTests,
} from "./runtime";
import { useTerminalStore } from "./terminalStore";

const { invoke, toast } = vi.hoisted(() => ({
  invoke: vi.fn(),
  toast: Object.assign(vi.fn(), { error: vi.fn() }),
}));
vi.mock("@tauri-apps/api/core", async (original) => ({
  ...(await original<typeof import("@tauri-apps/api/core")>()),
  invoke,
}));
vi.mock("sonner", () => ({ toast }));

const paste = vi.fn();
const input = vi.fn();
const modes = { bracketedPaste: false, fullScreen: false };

beforeEach(() => {
  vi.clearAllMocks();
  Object.assign(modes, { bracketedPaste: false, fullScreen: false });
  getDefaultTerminalRuntimeRegistry(() => ({
    open: vi.fn(),
    write: vi.fn(),
    focus: vi.fn(),
    fit: vi.fn(),
    dispose: vi.fn(),
    look: () => ({ selection: "", link: null, usesMouse: false, ...modes }),
    paste,
    input,
  })).acquire("t");
  const store = useTerminalStore.getState();
  store.ensureSession("t", "shop");
  store.markRunning("t", "/shop");
});
afterEach(() => {
  cleanup();
  resetDefaultTerminalRuntimeRegistryForTests();
  useTerminalStore.setState({ sessions: {} });
  useUiStore.setState({ pasteQuestion: null });
});

it("pastes one line, and does not run it", () => {
  pasteText("t", "rm -r build\n");
  expect(paste).toHaveBeenCalledExactlyOnceWith("rm -r build");
});

it.each(["ls\r", "ls\r\n", "ls\n"])("takes %j for one line", (text) => {
  pasteText("t", text);
  expect(paste).toHaveBeenCalledExactlyOnceWith("ls");
});

it("pastes nothing into the shell that comes next", async () => {
  const found = vi.spyOn(liveSession, "findLiveSession");
  const isShell = (number: number) =>
    found.mockReturnValue({ shell: () => number } as LiveSession);
  isShell(1);
  invoke.mockImplementation(async () => {
    isShell(2);
    return "ls";
  });
  await pasteClipboard("t");
  expect(paste).not.toHaveBeenCalled();

  render(<PasteQuestion />);
  act(() => pasteText("t", "one\ntwo"));
  isShell(3);
  fireEvent.click(screen.getByRole("button", { name: "Paste" }));
  expect(paste).not.toHaveBeenCalled();
  found.mockRestore();
});

it("leaves the text alone when the program can tell that it is pasted", () => {
  modes.bracketedPaste = true;
  pasteText("t", "a\nb\n");
  expect(paste).toHaveBeenCalledExactlyOnceWith("a\nb\n");
});

it("asks nothing in an editor on the whole screen", () => {
  modes.fullScreen = true;
  pasteText("t", "a\nb");
  expect(paste).toHaveBeenCalledExactlyOnceWith("a\nb");
});

it("asks before a shell would run several lines", () => {
  render(<PasteQuestion />);
  act(() => pasteText("t", "one\ntwo\r\nthree\nfour\n"));
  expect(paste).not.toHaveBeenCalled();
  expect(screen.getByRole("alertdialog")).toHaveTextContent("Paste 4 lines?");
  expect(screen.getByRole("alertdialog")).toHaveTextContent("and 1 more line");
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  expect(screen.queryByRole("alertdialog")).toBeNull();
  expect(paste).not.toHaveBeenCalled();

  act(() => pasteText("t", "one\ntwo"));
  fireEvent.click(screen.getByRole("button", { name: "Paste" }));
  expect(paste).toHaveBeenCalledExactlyOnceWith("one\ntwo");
  expect(screen.queryByRole("alertdialog")).toBeNull();
});

it("does not run what is pasted with a key that is still down", () => {
  render(<PasteQuestion />);
  act(() => pasteText("t", "one\ntwo"));
  fireEvent.click(screen.getByRole("button", { name: "Paste" }));
  const held = { key: "Enter", code: "Enter", repeat: true };
  expect(fireEvent.keyDown(document.body, held)).toBe(false);
  fireEvent.keyUp(document.body, held);
});

it("asks one question at a time, about the terminal that was asked about", () => {
  act(() => pasteText("t", "one\ntwo"));
  const asked = useUiStore.getState().pasteQuestion;
  act(() => pasteText("t", "three\nfour"));
  expect(useUiStore.getState().pasteQuestion).toBe(asked);
});

it("lets Claude take a picture from the clipboard, and says so elsewhere", async () => {
  invoke.mockResolvedValue(null);
  await pasteClipboard("t");
  expect(toast).toHaveBeenCalledWith("There is no text on the clipboard.");
  expect(input).not.toHaveBeenCalled();
  useTerminalStore.getState().setForegroundProcessTitle("t", "Claude Code");
  await pasteClipboard("t");
  expect(input).toHaveBeenCalledOnce();
  expect(paste).not.toHaveBeenCalled();
});

it("says when the clipboard cannot be read", async () => {
  invoke.mockRejectedValue(new Error("no"));
  await pasteClipboard("t");
  expect(toast.error).toHaveBeenCalledWith("Could not read the clipboard", {
    description: "no",
  });
});
