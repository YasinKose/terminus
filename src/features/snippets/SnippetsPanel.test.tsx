import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  getDefaultTerminalRuntimeRegistry,
  resetDefaultTerminalRuntimeRegistryForTests,
} from "@/features/terminal/runtime/TerminalRuntimeRegistry";
import { useWorkspaceStore } from "@/features/workspaces/workspaceStore";
import { reportError } from "@/lib/errors";
import type { CommandApi } from "@/lib/tauri/pty";
import { addTerminal } from "@/features/sessions/sessionActions";
import { useEditorStore } from "@/features/editor/editorStore";
import * as liveSession from "@/features/terminal/liveSession";
import type { LiveSession } from "@/features/terminal/liveSession";
import { useTerminalStore } from "@/features/terminal/terminalStore";
import { useUiStore } from "@/features/ui/uiStore";
import type { SnippetsApi } from "@/lib/tauri/snippets";
import { SnippetsPanel } from "./SnippetsPanel";
import { useSnippetStore } from "./snippetStore";

const { toast } = vi.hoisted(() => ({ toast: vi.fn() }));
vi.mock("sonner", () => ({ toast }));
vi.mock("@/lib/errors", () => ({ reportError: vi.fn() }));
vi.mock("@/features/sessions/sessionActions", async (original) => ({
  ...(await original<object>()),
  addTerminal: vi.fn(),
}));

const writePty = vi.fn<CommandApi["writePty"]>();
const runInPty = vi.fn<CommandApi["runInPty"]>();
const modes = { bracketedPaste: true, fullScreen: false };
let body = "pnpm build";
/** What the user types in the terminal itself. */
const typed = vi.fn();

function Terminal({ id }: { id: string }) {
  return <textarea aria-label={id} onKeyDown={(event) => typed(event.key)} />;
}

beforeEach(() => {
  vi.stubGlobal(
    "ResizeObserver",
    class ResizeObserver {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  writePty.mockReset().mockResolvedValue(undefined);
  runInPty.mockReset().mockResolvedValue(true);
  toast.mockClear();
  vi.mocked(reportError).mockClear();
  Object.assign(modes, { bracketedPaste: true, fullScreen: false });
  body = "pnpm build";
  typed.mockClear();
  useSnippetStore.getState().setCommandApi({ writePty, runInPty });
  useSnippetStore.getState().setApi({
    list: async () => [
      { id: "s1", name: "Build", body, createdAt: 1, updatedAt: 1 },
    ],
    scanMakefile: async () => [
      { name: "deploy", command: "make deploy", description: null },
    ],
  } as unknown as SnippetsApi);
  getDefaultTerminalRuntimeRegistry(() => ({
    open: vi.fn(),
    write: vi.fn(),
    focus: () => screen.getByLabelText("t1").focus(),
    fit: vi.fn(),
    dispose: vi.fn(),
    look: () => ({ selection: "", link: null, usesMouse: false, ...modes }),
  }))
    .acquire("t1")
    .attach(document.createElement("div"));
  useTerminalStore.getState().ensureSession("t1", "p1");
  useTerminalStore.getState().markRunning("t1", "/p1");
  useWorkspaceStore.setState({
    activeWorkspaceId: "w1",
    workspaces: [
      {
        id: "w1",
        projectId: "p1",
        name: "Main",
        position: 0,
        createdAt: 0,
        updatedAt: 0,
        initialized: true,
        activePaneId: "t1",
        rootJson: JSON.stringify({
          type: "terminal",
          id: "t1",
          profileId: null,
          titleOverride: null,
        }),
      },
    ],
  });
});

afterEach(() => {
  cleanup();
  resetDefaultTerminalRuntimeRegistryForTests();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  useTerminalStore.setState({ sessions: {} });
  useUiStore.setState({ pasteQuestion: null });
});

function show(projectId = "p1") {
  render(
    <TooltipProvider>
      <Terminal id="t1" />
      <Terminal id="t2" />
      <SnippetsPanel projectId={projectId} open onClose={vi.fn()} />
    </TooltipProvider>,
  );
}

const pasted = (text: string) => `\u001b[200~${text}\u001b[201~`;
const button = (name: string | RegExp) => screen.findByRole("button", { name });

async function choose(entry: string) {
  await userEvent.click(await button("More options for Build"));
  await userEvent.click(await screen.findByRole("menuitem", { name: entry }));
}

it.each([
  ["the play button", "Run Build", "pnpm build"],
  ["the one of a Makefile target", "Run deploy", "make deploy"],
])("%s runs it, and gives the keyboard to the terminal", async (_, name, text) => {
  show();
  await userEvent.click(await button(name));
  expect(runInPty.mock.calls).toEqual([["t1", pasted(text), false]]);
  expect(writePty).not.toHaveBeenCalled();
  expect(toast).not.toHaveBeenCalled();
  expect(screen.getByLabelText("t1")).toHaveFocus();
});

it("only writes it when the terminal does not wait for a command", async () => {
  runInPty.mockResolvedValue(false);
  show();
  await userEvent.click(await button("Run Build"));
  expect(writePty.mock.calls).toEqual([["t1", pasted("pnpm build")]]);
  expect(toast).toHaveBeenCalledExactlyOnceWith(
    expect.stringContaining("Written, but not run"),
  );
  expect(screen.getByLabelText("t1")).toHaveFocus();
});

it.each([
  [
    "the entry of the menu",
    "pnpm build",
    () => choose("Only write to the terminal"),
  ],
  [
    "a click on the name",
    "pnpm build",
    async () => userEvent.click(await button(/^Build/)),
  ],
  [
    "a click on a Makefile target",
    "make deploy",
    async () => userEvent.click(await button(/^deploy/)),
  ],
])("%s only writes, and Enter then goes to the terminal", async (_, text, act) => {
  // As targets of a Makefile were saved.
  body = "pnpm build\n";
  show();
  await act();
  expect(writePty.mock.calls).toEqual([["t1", pasted(text)]]);
  expect(runInPty).not.toHaveBeenCalled();
  expect(screen.getByLabelText("t1")).toHaveFocus();
  await userEvent.keyboard("{Enter}");
  expect(typed.mock.calls).toEqual([["Enter"]]);
  expect(writePty).toHaveBeenCalledOnce();
});

it("asks before it writes lines that the shell would run", async () => {
  modes.bracketedPaste = false;
  body = "cd app\npnpm build\n";
  show();
  await choose("Only write to the terminal");
  expect(writePty).not.toHaveBeenCalled();
  expect(useUiStore.getState().pasteQuestion).toMatchObject({
    sessionId: "t1",
    text: "cd app\npnpm build",
  });
});

it("asks as well before lines go to a program that draws its own screen", async () => {
  Object.assign(modes, { bracketedPaste: false, fullScreen: true });
  runInPty.mockResolvedValue(false);
  body = "yes\nno";
  show();
  await userEvent.click(await button("Run Build"));
  expect(writePty).not.toHaveBeenCalled();
  expect(toast).not.toHaveBeenCalled();
  expect(useUiStore.getState().pasteQuestion).toMatchObject({ text: "yes\nno" });
});

it("leaves the shell alone that took the place of the one it was meant for", async () => {
  let shell = 1;
  vi.spyOn(liveSession, "findLiveSession").mockImplementation(
    () => ({ shell: () => shell }) as unknown as LiveSession,
  );
  runInPty.mockImplementation(async () => {
    shell = 2;
    return false;
  });
  show();
  await userEvent.click(await button("Run Build"));
  expect(writePty).not.toHaveBeenCalled();
});

it("writes nothing where the shell has ended", async () => {
  show();
  act(() => useTerminalStore.getState().markExited("t1", 0));
  await userEvent.click(await button("Run Build"));
  expect(runInPty).not.toHaveBeenCalled();
  expect(writePty).not.toHaveBeenCalled();
  expect(reportError).toHaveBeenCalledOnce();
});

it.each([
  ["Run Build", true],
  ["Run Build", false],
  [/^Build/, true],
  [/^Build/, false],
] as const)(
  "%s hides an editor over the terminal, and none beside it (%s)",
  async (name, covers) => {
    show();
    useEditorStore.setState({ isOpen: true, covers });
    await userEvent.click(await button(name));
    expect(useEditorStore.getState().isOpen).toBe(!covers);
  },
);

it("runs lines one after the other in a shell that knows no pastes", async () => {
  modes.bracketedPaste = false;
  body = "cd app\r\npnpm build\n";
  show();
  await userEvent.click(await button("Run Build"));
  expect(runInPty.mock.calls).toEqual([["t1", "cd app\rpnpm build", false]]);
});

it("does not let a text say that the paste ends in the middle of it", async () => {
  body = "echo \u001b[201~; rm x";
  show();
  await userEvent.click(await button("Run Build"));
  expect(runInPty.mock.calls[0]?.[1]).toBe(pasted("echo \u241b[201~; rm x"));
});

it("shows keys that hide in a text, and does not press them", async () => {
  body = "a\u0015b\u007f\tc\n\u0000d";
  show();
  await userEvent.click(await button("Run Build"));
  expect(runInPty.mock.calls[0]?.[1]).toBe(
    pasted("a\u2415b\u2421\tc\r\u2400d"),
  );
});

it("has nothing to run in an empty one", async () => {
  body = " \n";
  show();
  expect(await button("Run Build")).toBeDisabled();
});

it("runs it once for a double click", async () => {
  show();
  await userEvent.dblClick(await button("Run Build"));
  expect(runInPty).toHaveBeenCalledOnce();
});

describe("in a new terminal", () => {
  const start = () => {
    useTerminalStore.getState().ensureSession("t2", "p1");
    useTerminalStore.getState().markStarting("t2");
  };
  beforeEach(() => {
    vi.mocked(addTerminal)
      .mockReset()
      .mockImplementation(async () => {
        await new Promise((resolve) => setTimeout(resolve));
        screen.getByLabelText("t2").focus();
        return "t2";
      });
  });

  it("waits for its shell, and leaves the other one alone", async () => {
    show();
    await choose("Run in a new terminal");
    expect(addTerminal).toHaveBeenCalledExactlyOnceWith("w1", {});
    act(start);
    await act(async () => undefined);
    expect(runInPty).not.toHaveBeenCalled();
    act(() => useTerminalStore.getState().markRunning("t2", "/p1"));
    await waitFor(() =>
      expect(runInPty.mock.calls).toEqual([["t2", "pnpm build", true]]),
    );
    expect(writePty).not.toHaveBeenCalled();
    expect(toast).not.toHaveBeenCalled();
    // The arrow must not take it back.
    expect(screen.getByLabelText("t2")).toHaveFocus();
  });

  it("says when it could not run there, and writes it nowhere else", async () => {
    show();
    await choose("Run in a new terminal");
    act(start);
    act(() => useTerminalStore.getState().markExited("t2", 1));
    await waitFor(() =>
      expect(toast).toHaveBeenCalledExactlyOnceWith(
        expect.stringContaining("Not run in the new terminal"),
      ),
    );
    expect(runInPty).not.toHaveBeenCalled();
    expect(writePty).not.toHaveBeenCalled();
  });

  it("does not run in the shell that the user started again there", async () => {
    let shell = 1;
    vi.spyOn(liveSession, "findLiveSession").mockImplementation(
      () => ({ shell: () => shell }) as unknown as LiveSession,
    );
    body = "a\nb";
    show();
    await choose("Run in a new terminal");
    act(start);
    act(() => useTerminalStore.getState().markRunning("t2", "/p1"));
    await act(async () => undefined);
    // Until then it waits for the shell to say that it knows pastes.
    expect(runInPty).not.toHaveBeenCalled();
    shell = 2;
    await waitFor(() => expect(toast).toHaveBeenCalledOnce(), { timeout: 3000 });
    expect(runInPty).not.toHaveBeenCalled();
  });

  it.each([true, false])(
    "hides an editor only when it covers the terminals: %s",
    async (covers) => {
      show();
      useEditorStore.setState({ isOpen: true, covers });
      await choose("Run in a new terminal");
      expect(useEditorStore.getState().isOpen).toBe(!covers);
    },
  );

  it("needs a workspace of this project", async () => {
    show("p2");
    await userEvent.click(await button("More options for Build"));
    expect(
      await screen.findByRole("menuitem", { name: "Run in a new terminal" }),
    ).toHaveAttribute("aria-disabled", "true");
  });
});

it("an Enter that is held down neither runs it again nor reaches the terminal", async () => {
  show();
  const play = await button("Run Build");
  const again = () =>
    fireEvent.keyDown(document.activeElement!, { key: "Enter", repeat: true });
  play.focus();
  fireEvent.keyDown(play, { key: "Enter" });
  fireEvent.click(play);
  // Not prevented, the browser would press the button once more.
  expect(again()).toBe(false);
  await act(async () => undefined);
  expect(screen.getByLabelText("t1")).toHaveFocus();
  expect(again()).toBe(false);
  expect(typed).not.toHaveBeenCalled();
});

it.each(["Enter", " "])("%j held down on the arrow chooses nothing", async (key) => {
  show();
  const arrow = await button("More options for Build");
  arrow.focus();
  fireEvent.keyDown(arrow, { key });
  await screen.findByRole("menu");
  await waitFor(() => expect(document.activeElement).not.toBe(arrow));
  fireEvent.keyDown(document.activeElement!, { key, repeat: true });
  await act(async () => undefined);
  expect(screen.getByRole("menu")).toBeVisible();
  expect(writePty).not.toHaveBeenCalled();
});

it("says that something would be lost while the form has text", async () => {
  const holdsWork = () => useUiStore.getState().panelHoldsWork;
  show();
  const name = await screen.findByLabelText("Name");
  expect(holdsWork()).toBe(false);
  await userEvent.type(name, "a");
  expect(holdsWork()).toBe(true);
  await userEvent.clear(name);
  expect(holdsWork()).toBe(false);
  await userEvent.type(screen.getByLabelText("Terminal input"), "ls");
  expect(holdsWork()).toBe(true);
  act(() => useSnippetStore.setState({ draftName: "", draftBody: "" }));
  expect(holdsWork()).toBe(false);

  // What is changed in the window is lost with the panel too.
  await userEvent.click(await button("Edit Build"));
  expect(holdsWork()).toBe(true);
  cleanup();
  expect(holdsWork()).toBe(false);
});

it("does not take the keyboard from where the user went meanwhile", async () => {
  let ran = () => undefined as void;
  runInPty.mockReturnValue(new Promise((done) => (ran = () => done(true))));
  show();
  await userEvent.click(await button("Run Build"));
  act(() => useWorkspaceStore.setState({ activeWorkspaceId: null }));
  await act(async () => ran());
  expect(screen.getByLabelText("t1")).not.toHaveFocus();
});

it("keeps the keyboard when nothing could be written", async () => {
  runInPty.mockRejectedValue(new Error("closed"));
  show();
  const play = await button("Run Build");
  await userEvent.click(play);
  expect(writePty).not.toHaveBeenCalled();
  expect(play).toHaveFocus();
});

it("writes nothing into a terminal of another project", async () => {
  show("p2");
  const play = await button("Run Build");
  await userEvent.click(play);
  expect(runInPty).not.toHaveBeenCalled();
  expect(writePty).not.toHaveBeenCalled();
  expect(play).toHaveFocus();
});
