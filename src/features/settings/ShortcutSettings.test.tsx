import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { useMemo, useState } from "react";
import {
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import type { CommandContext } from "@/features/command-palette/commandRegistry";
import i18n from "@/i18n";
import type { SettingsApi } from "@/lib/tauri/settings";
import { ShortcutHost } from "./ShortcutHost";
import { ShortcutSettings } from "./ShortcutSettings";
import {
  DEFAULT_SHORTCUTS,
} from "./shortcutModel";
import { useSettingsStore } from "./settingsStore";

function SettingsWithShortcutHost() {
  const [lastCommand, setLastCommand] = useState("none");
  const context = useMemo<CommandContext>(
    () => ({
      openSettings: () => undefined,
      toggleSidebar: () => undefined,
      toggleFocus: () => undefined,
      toggleZen: () => undefined,
      toggleGitPanel: () => undefined,
      toggleSnippetsPanel: () => undefined,
      toggleTasksPanel: () => undefined,
      toggleTmuxPanel: () => undefined,
      toggleEditor: () => undefined,
      toggleJira: () => undefined,
      openPalette: () => setLastCommand("palette"),
      newWorkspace: () => undefined,
      newTerminal: () => undefined,
      newTerminalChoices: [],
      splitHorizontal: () => undefined,
      splitVertical: () => undefined,
      closePane: () => undefined,
      stopTerminal: () => undefined,
      stopWorkspace: () => undefined,
      continueTerminal: () => undefined,
      hidePane: () => undefined,
      toggleWaiting: () => undefined,
      answerQuestions: () => undefined,
      nextWaiting: () => undefined,
      previousTerminal: () => undefined,
      findInTerminal: () => undefined,
      findInTerminals: () => undefined,
      askForTerminal: () => undefined,
      goToCommand: () => undefined,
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
      <ShortcutSettings />
      <output aria-label="Last command">{lastCommand}</output>
    </>
  );
}

describe("ShortcutSettings", () => {
  beforeEach(async () => {
    await i18n.changeLanguage("en");
    const api: SettingsApi = {
      saveProfile: vi.fn(async (profile) => profile),
      deleteProfile: vi.fn(async () => {}),
      saveSetting: vi.fn(async () => {}),
    };
    useSettingsStore.getState().setApi(api);
    useSettingsStore.setState({
      shortcuts: { ...DEFAULT_SHORTCUTS },
      shortcutRecording: false,
    });
  });

  it("records a shortcut even when the clicked button does not keep focus", async () => {
    render(<ShortcutSettings />);

    fireEvent.click(
      screen.getByRole("button", {
        name: "Change shortcut for Split horizontal",
      }),
    );
    expect(screen.getByText("Press keys…")).toBeInTheDocument();

    fireEvent.keyDown(document.body, {
      key: "g",
      code: "KeyG",
      metaKey: true,
    });
    fireEvent.keyUp(document.body, {
      key: "g",
      code: "KeyG",
      metaKey: true,
    });

    await waitFor(() => {
      expect(
        useSettingsStore.getState().shortcuts.splitHorizontal,
      ).toEqual({
        key: "g",
        meta: true,
        ctrl: false,
        alt: false,
        shift: false,
      });
    });
  });

  it("records new keys with Shift for the vertical split", async () => {
    render(<ShortcutSettings />);

    fireEvent.click(
      screen.getByRole("button", {
        name: "Change shortcut for Split vertical",
      }),
    );
    fireEvent.keyDown(document.body, {
      key: "g",
      code: "KeyG",
      metaKey: true,
      shiftKey: true,
    });

    await waitFor(() => {
      expect(useSettingsStore.getState().shortcuts.splitVertical).toEqual({
        key: "g",
        meta: true,
        ctrl: false,
        alt: false,
        shift: true,
      });
    });
  });

  it("records conflicts instead of running app shortcuts", async () => {
    render(<SettingsWithShortcutHost />);

    fireEvent.click(
      screen.getByRole("button", {
        name: "Change shortcut for Split horizontal",
      }),
    );
    fireEvent.keyDown(document.body, {
      key: "k",
      code: "KeyK",
      metaKey: true,
    });

    expect(
      screen.getByRole("status", { name: "Last command" }),
    ).toHaveTextContent("none");
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "These keys are already used by “Command palette”.",
    );
  });

  it("does not hold back a change for a conflict between two others", async () => {
    const { closePane, openSettings } = DEFAULT_SHORTCUTS;
    useSettingsStore.setState({
      shortcuts: { ...DEFAULT_SHORTCUTS, hidePane: closePane },
    });
    const free = { ...openSettings, key: "g" };
    expect(
      await useSettingsStore.getState().setShortcut("openSettings", free),
    ).toEqual({ ok: true });
    expect(useSettingsStore.getState().shortcuts.openSettings).toEqual(free);
  });

  it("lists what belongs together and says what each one does", () => {
    render(<ShortcutSettings />);

    const agents = screen.getByRole("region", { name: "Agents and Claude" });
    expect(
      within(agents)
        .getAllByRole("button")
        .map((button) => button.getAttribute("aria-label")),
    ).toEqual([
      "Change shortcut for My agents",
      "Change shortcut for Go to the next waiting terminal",
      "Change shortcut for Answer the questions of agents",
      "Change shortcut for Find a terminal or ask Claude",
    ]);
    const answer = within(agents).getByRole("button", {
      name: "Change shortcut for Answer the questions of agents",
    });
    expect(answer).toHaveAccessibleDescription(
      /what claude sessions ask you, one after the other/i,
    );
    expect(screen.getAllByRole("region")).toHaveLength(6);
  });

  it("shows the keys by their names", () => {
    const system = vi.spyOn(navigator, "userAgent", "get");
    system.mockReturnValue("Macintosh");
    onTestFinished(() => system.mockRestore());
    render(<ShortcutSettings />);

    const hide = screen.getByRole("button", {
      name: "Change shortcut for Hide terminal",
    });
    expect(
      [...hide.querySelectorAll("kbd")].map((key) => key.textContent),
    ).toEqual(["Shift", "Command", "H"]);
    // Who does not see the page has to learn them, too.
    expect(hide).toHaveAccessibleDescription(/^Shift Command H /);
    fireEvent.click(hide);
    expect(hide).toHaveAccessibleDescription(/^Press keys… /);
  });

  it("does not promise on Windows what only works elsewhere", () => {
    const system = vi.spyOn(navigator, "userAgent", "get");
    onTestFinished(() => system.mockRestore());
    const telling = /tell an agent something/i;

    system.mockReturnValue("Macintosh");
    const { unmount } = render(<ShortcutSettings />);
    expect(screen.getByText(telling)).toBeInTheDocument();
    unmount();

    system.mockReturnValue("Windows NT 10.0");
    render(<ShortcutSettings />);
    expect(screen.queryByText(telling)).not.toBeInTheDocument();
    expect(screen.getByText(/you answer in the terminal/i)).toBeInTheDocument();
  });
});
