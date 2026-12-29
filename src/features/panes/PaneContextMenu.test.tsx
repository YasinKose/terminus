import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { useSessionMemory } from "@/features/sessions/sessionMemory";
import { useTerminalStore } from "@/features/terminal/terminalStore";
import {
  getDefaultTerminalRuntimeRegistry,
  resetDefaultTerminalRuntimeRegistryForTests,
  type TerminalLook,
} from "@/features/terminal/runtime";
import { useSettingsStore } from "@/features/settings/settingsStore";
import { useUiStore } from "@/features/ui/uiStore";
import { useWorkspaceStore } from "@/features/workspaces/workspaceStore";
import type { ProfileRecord, WorkspaceView } from "@/lib/tauri/contracts";
import { PaneContextMenu, type PaneContextMenuProps } from "./PaneContextMenu";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", async (original) => ({
  ...(await original<typeof import("@tauri-apps/api/core")>()),
  invoke,
}));

const plain: TerminalLook = {
  selection: "",
  link: null,
  usesMouse: false,
  bracketedPaste: true,
  fullScreen: false,
};
let look: TerminalLook;
let clipboard: string | null;
const terminal = {
  paste: vi.fn(),
  input: vi.fn(),
  focus: vi.fn(),
  selectAll: vi.fn(),
};
const actions = {
  onOpen: vi.fn(),
  onSplit: vi.fn(),
  onToggleFocus: vi.fn(),
  onHide: vi.fn(),
  onRename: vi.fn(),
  onSelectProfile: vi.fn(),
  onStop: vi.fn(),
  onContinue: vi.fn(),
  onClose: vi.fn(),
};

function sample(overrides: Partial<ProfileRecord> = {}): ProfileRecord {
  return {
    id: "p1",
    name: "Default",
    executable: null,
    argsJson: "[]",
    envJson: "{}",
    cwdOverride: null,
    isDefault: true,
    ...overrides,
  };
}

const uiAtStart = useUiStore.getState();
const settingsAtStart = useSettingsStore.getState();

beforeEach(() => {
  vi.clearAllMocks();
  look = plain;
  clipboard = "ls";
  invoke.mockImplementation(async (command: string) => {
    if (command === "read_clipboard_text") return clipboard;
    if (command === "list_editors") return ["zed", "system"];
    if (command === "session_cwd") return "/shop/api";
    return undefined;
  });
  const runtime = getDefaultTerminalRuntimeRegistry(() => ({
    open: vi.fn(),
    write: vi.fn(),
    fit: vi.fn(),
    dispose: vi.fn(),
    look: () => look,
    ...terminal,
  })).acquire("t");
  runtime.attach(document.createElement("div"));
  const store = useTerminalStore.getState();
  store.ensureSession("t", "shop");
  store.markRunning("t", "/shop");
});
afterEach(async () => {
  cleanup();
  // A menu gives the keyboard back a moment after it is gone.
  await new Promise((resolve) => setTimeout(resolve));
  resetDefaultTerminalRuntimeRegistryForTests();
  useTerminalStore.setState({ sessions: {} });
  useWorkspaceStore.setState({ workspaces: [] });
  useUiStore.setState(uiAtStart, true);
  useSettingsStore.setState(settingsAtStart, true);
});

function open(props: Partial<PaneContextMenuProps> = {}) {
  render(
    <PaneContextMenu
      sessionId="t"
      profiles={[]}
      selectedProfileId={null}
      isAlone={false}
      isEnlarged={false}
      {...actions}
      {...props}
    >
      <button type="button">pane</button>
    </PaneContextMenu>,
  );
  fireEvent.contextMenu(screen.getByRole("button", { name: "pane" }));
}
const item = (name: string | RegExp) => screen.getByRole("menuitem", { name });
const names = () =>
  screen.getAllByRole("menuitem").map((each) => each.textContent);
const choose = async (name: string | RegExp) => {
  await act(async () => fireEvent.click(item(name)));
};

describe("PaneContextMenu", () => {
  it("offers to stop what can be stopped, and to go on with it", async () => {
    open();
    expect(names()).not.toContain("Continue");
    await choose("Stop terminal…");
    await waitFor(() => expect(actions.onStop).toHaveBeenCalledOnce());
    cleanup();

    open({ onStop: null });
    expect(names()).not.toContain("Stop terminal…");
    cleanup();

    useTerminalStore.setState({ sessions: {} });
    useSessionMemory.setState({ entries: { t: { stopped: true } } });
    open();
    expect(names()).not.toContain("Stop terminal…");
    for (const name of [/^Paste/, "Select all", /^Find in terminal/]) {
      expect(item(name)).toHaveAttribute("data-disabled");
    }
    await choose("Continue");
    await waitFor(() => expect(actions.onContinue).toHaveBeenCalledOnce());
    useSessionMemory.setState({ entries: {} });
  });

  it("pastes, copies and selects without the keyboard", async () => {
    look = { ...plain, selection: "total: 12" };
    open();
    expect(actions.onOpen).toHaveBeenCalledOnce();
    await choose(/^Paste/);
    expect(terminal.paste).toHaveBeenCalledExactlyOnceWith("ls");
    await waitFor(() => expect(terminal.focus).toHaveBeenCalled());

    fireEvent.contextMenu(screen.getByRole("button", { name: "pane" }));
    await choose(/^Copy/);
    expect(invoke).toHaveBeenCalledWith("write_clipboard_text", {
      text: "total: 12",
    });
    fireEvent.contextMenu(screen.getByRole("button", { name: "pane" }));
    await choose("Select all");
    expect(terminal.selectAll).toHaveBeenCalledOnce();
  });

  it("says how to select in a program that uses the mouse", () => {
    look = { ...plain, usesMouse: true };
    open();
    expect(item(/^Copyselect with/)).toHaveAttribute("aria-disabled", "true");
  });

  it("pastes nothing into a shell that has ended", () => {
    useTerminalStore.getState().markExited("t", 0);
    open();
    expect(item(/^Paste/)).toHaveAttribute("aria-disabled", "true");
  });

  it("begins with the link or the file under the pointer", async () => {
    look = { ...plain, link: { kind: "web", url: "https://a.b/c" } };
    open();
    expect(names().slice(0, 2)).toEqual(["Open link", "Copy link"]);
    await choose("Copy link");
    expect(invoke).toHaveBeenCalledWith("write_clipboard_text", {
      text: "https://a.b/c",
    });

    look = {
      ...plain,
      link: { kind: "file", place: { path: "/shop/a.ts", line: 3 } },
    };
    fireEvent.contextMenu(screen.getByRole("button", { name: "pane" }));
    expect(names().slice(0, 2)).toEqual(["Open file", "Copy file path"]);
    await choose("Open file");
    expect(invoke).toHaveBeenCalledWith("open_file", {
      path: "/shop/a.ts",
      line: 3,
    });
  });

  it("links the terminal to an issue once projects of Jira are known", async () => {
    const setLinking = vi.fn();
    useUiStore.setState({ setLinking });
    const site = "https://example.atlassian.net";
    useSettingsStore.setState({ jiraProjects: { site, codes: ["ABC"] } });
    open();
    await choose("Link to a Jira issue…");
    // Its window takes the keyboard, not the terminal.
    await waitFor(() => expect(setLinking).toHaveBeenCalledWith({ sessionId: "t" }));
    expect(terminal.focus).not.toHaveBeenCalled();
    cleanup();

    const jira = { site, key: "ABC-1", title: "Refund twice" };
    useSessionMemory.setState({ entries: { t: { jira } } });
    open();
    expect(screen.queryByText("Link to a Jira issue…")).toBeNull();
    expect(screen.getByText("Link to another issue…")).toBeInTheDocument();
    cleanup();

    useSettingsStore.setState({ jiraProjects: null });
    open();
    expect(screen.queryByRole("menuitem", { name: /issue/ })).toBeNull();
    useSessionMemory.setState({ entries: {} });
  });

  it("keeps the info open until it is hidden, and leads to Git", async () => {
    open();
    await choose("Show info");
    expect(useUiStore.getState().shownInfo).toEqual({ t: true });
    fireEvent.contextMenu(screen.getByRole("button", { name: "pane" }));
    await choose("Hide info");
    expect(useUiStore.getState().shownInfo).toEqual({});
    fireEvent.contextMenu(screen.getByRole("button", { name: "pane" }));
    await choose("Git changes");
    expect(useUiStore.getState().sidePanel).toBe("git");
  });

  it("shows the folder where the user wants it", async () => {
    open();
    const folder = async () => {
      fireEvent.pointerMove(item("Folder"));
      fireEvent.click(item("Folder"));
      await screen.findByRole("menuitem", { name: "Copy path" });
    };
    await folder();
    await choose("Copy path");
    expect(invoke).toHaveBeenCalledWith("write_clipboard_text", {
      text: "/shop/api",
    });
    fireEvent.contextMenu(screen.getByRole("button", { name: "pane" }));
    await folder();
    await choose("Open in editor");
    expect(invoke).toHaveBeenCalledWith("open_session_folder", {
      sessionId: "t",
      inEditor: true,
    });
  });

  it("leaves out what has no use here", async () => {
    open({ isAlone: true });
    for (const name of [/^Enlarge/, /^Move/, "Profile"]) {
      expect(screen.queryByRole("menuitem", { name })).toBeNull();
    }
    cleanup();
    useWorkspaceStore.setState({
      workspaces: [{ id: "a" }, { id: "b" }] as WorkspaceView[],
    });
    open({ isEnlarged: true });
    expect(item(/^Restore size/)).toBeVisible();
    await choose(/^Move/);
    await waitFor(() => expect(useUiStore.getState().moving).toBe("t"));
  });

  it("shows the keys that the user has chosen", () => {
    const { shortcuts } = useSettingsStore.getState();
    const none = { key: "", meta: false, ctrl: false, alt: false, shift: false };
    useSettingsStore.setState({
      shortcuts: {
        ...shortcuts,
        hidePane: { ...none, key: "y", ctrl: true },
        closePane: none,
      },
    });
    open();
    expect(item(/^Hide(⌃|Ctrl\+)Y$/)).toBeVisible();
    expect(item("Close terminal…")).toBeVisible();
  });

  it("leaves the keyboard to what opens next", async () => {
    // The menu would take it back as long as it is there.
    actions.onRename.mockImplementation(() =>
      expect(screen.queryByRole("menu")).toBeNull(),
    );
    open();
    await choose("Rename terminal…");
    await waitFor(() => expect(actions.onRename).toHaveBeenCalledOnce());
    expect(terminal.focus).not.toHaveBeenCalled();
  });

  it("offers the profiles of the user", async () => {
    open({
      profiles: [
        sample({ id: "default", name: "Zsh", isDefault: true }),
        sample({ id: "fish", name: "Fish", isDefault: false }),
      ],
    });
    fireEvent.pointerMove(screen.getByText("Profile"));
    fireEvent.click(screen.getByText("Profile"));
    expect(await screen.findByText("Global default — Zsh")).toBeVisible();
    fireEvent.click(screen.getByText("Fish"));
    expect(actions.onSelectProfile).toHaveBeenCalledWith("fish");
  });
});
