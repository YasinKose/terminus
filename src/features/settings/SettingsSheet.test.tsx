import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import type { SettingsApi } from "@/lib/tauri/settings";
import { SettingsSheet } from "./SettingsSheet";
import { useSettingsStore } from "./settingsStore";
import i18n from "@/i18n";
import { useAppearanceStore } from "@/features/appearance/appearanceStore";
import { DEFAULT_APPEARANCE } from "@/features/appearance/presets";

vi.mock("@/lib/tauri/fonts", () => ({
  tauriFontsApi: {
    listTerminalFonts: async () => ["Menlo", "MesloLGS NF"],
    resolveTerminalFont: async (family: string) =>
      family === "MesloLGS NF"
        ? { family, source: "webView", faces: [] }
        : null,
    readTerminalFontFace: async () => new ArrayBuffer(0),
  },
}));

const listEditors = vi.hoisted(() => vi.fn());
vi.mock("@/lib/tauri/files", async (original) => ({
  ...(await original<typeof import("@/lib/tauri/files")>()),
  listEditors,
}));

describe("SettingsSheet confirmations", () => {
  beforeEach(async () => {
    await i18n.changeLanguage("en");
    useSettingsStore.setState({
      settingsOpen: true,
      settingsTab: "shortcuts",
      shortcutRecording: false,
      confirmTerminalClose: true,
      confirmWorkspaceClose: true,
    });
    useAppearanceStore.setState({
      appearance: {
        ...DEFAULT_APPEARANCE,
        terminal: { ...DEFAULT_APPEARANCE.terminal },
      },
    });
  });

  it("exposes independent terminal and workspace confirmation checkboxes", async () => {
    const api: SettingsApi = {
      saveProfile: vi.fn(async (profile) => profile),
      deleteProfile: vi.fn(async () => {}),
      saveSetting: vi.fn(async () => {}),
    };
    useSettingsStore.getState().setApi(api);
    const user = userEvent.setup();

    render(<SettingsSheet />);

    await user.click(
      screen.getByRole("button", { name: /confirmations/i }),
    );

    const terminalConfirmation = screen.getByRole("checkbox", {
      name: /ask before closing a terminal/i,
    });
    const workspaceConfirmation = screen.getByRole("checkbox", {
      name: /ask before closing a workspace/i,
    });

    expect(terminalConfirmation).toBeChecked();
    expect(workspaceConfirmation).toBeChecked();

    await user.click(terminalConfirmation);

    expect(api.saveSetting).toHaveBeenCalledWith(
      "confirmClose.stopOrClose",
      false,
    );
    expect(terminalConfirmation).not.toBeChecked();
    expect(workspaceConfirmation).toBeChecked();
  });

  it("stays open when Escape gives up a new shortcut", async () => {
    render(<SettingsSheet />);
    const hide = () =>
      screen.getByRole("button", { name: "Change shortcut for Hide terminal" });
    fireEvent.click(hide());
    expect(hide()).toHaveTextContent("Press keys…");

    fireEvent.keyDown(document.body, { key: "Escape", code: "Escape" });
    await waitFor(() => expect(hide()).not.toHaveTextContent("Press keys…"));
    // The key is still held down.
    fireEvent.keyDown(document.body, {
      key: "Escape",
      code: "Escape",
      repeat: true,
    });
    expect(useSettingsStore.getState().settingsOpen).toBe(true);

    fireEvent.keyUp(document.body, { key: "Escape", code: "Escape" });
    fireEvent.keyDown(document.body, { key: "Escape", code: "Escape" });
    expect(useSettingsStore.getState().settingsOpen).toBe(false);
  });

  it("offers English and Turkish in appearance settings", async () => {
    const api: SettingsApi = {
      saveProfile: vi.fn(async (profile) => profile),
      deleteProfile: vi.fn(async () => {}),
      saveSetting: vi.fn(async () => {}),
    };
    useSettingsStore.getState().setApi(api);
    const user = userEvent.setup();

    render(<SettingsSheet />);

    await user.click(screen.getByRole("button", { name: /appearance/i }));

    expect(
      screen.getByRole("combobox", { name: /application language/i }),
    ).toBeInTheDocument();
    expect(screen.getByRole("option", { name: "English" })).toBeInTheDocument();
    expect(screen.getByRole("option", { name: "Türkçe" })).toBeInTheDocument();
  });

  it("lets Claude continue without permission questions once asked for", async () => {
    const saveSetting = vi.fn(async () => {});
    useSettingsStore.getState().setApi({
      saveProfile: vi.fn(async (profile) => profile),
      deleteProfile: vi.fn(async () => {}),
      saveSetting,
    });
    const user = userEvent.setup();
    const system = vi.spyOn(navigator, "userAgent", "get");
    system.mockReturnValue("Macintosh");
    onTestFinished(() => system.mockRestore());
    render(<SettingsSheet />);
    await user.click(screen.getByRole("button", { name: /claude code/i }));
    const choice = screen.getByRole("checkbox", {
      name: /without asking for permission/i,
    });
    expect(choice).not.toBeChecked();
    await user.click(choice);
    expect(choice).toBeChecked();
    expect(saveSetting).toHaveBeenCalledExactlyOnceWith(
      "claude.skipPermissions",
      true,
    );
  });

  it("switches the open settings UI to Turkish immediately", async () => {
    const api: SettingsApi = {
      saveProfile: vi.fn(async (profile) => profile),
      deleteProfile: vi.fn(async () => {}),
      saveSetting: vi.fn(async () => {}),
    };
    useSettingsStore.getState().setApi(api);
    const user = userEvent.setup();

    render(<SettingsSheet />);

    await user.click(screen.getByRole("button", { name: /appearance/i }));
    await user.selectOptions(
      screen.getByRole("combobox", { name: /application language/i }),
      "tr",
    );

    expect(
      await screen.findByRole("heading", { name: "Ayarlar" }),
    ).toBeVisible();
    expect(screen.getByRole("heading", { name: "Görünüm" })).toBeVisible();
    expect(api.saveSetting).toHaveBeenCalledWith("ui.language", "tr");
  });

  it("offers accessible professional terminal appearance controls", async () => {
    const api: SettingsApi = {
      saveProfile: vi.fn(async (profile) => profile),
      deleteProfile: vi.fn(async () => {}),
      saveSetting: vi.fn(async () => {}),
    };
    useSettingsStore.getState().setApi(api);
    useAppearanceStore.getState().setApi(api);
    const user = userEvent.setup();

    render(<SettingsSheet />);

    await user.click(screen.getByRole("button", { name: /appearance/i }));

    expect(
      screen.getByRole("heading", { name: "Terminal typography" }),
    ).toBeVisible();
    expect(
      screen.getByLabelText("Terminal appearance preview"),
    ).toBeVisible();
    expect(
      screen.getByRole("combobox", { name: "Terminal font" }),
    ).toHaveValue("jetbrains-mono");
    expect(
      screen.getByRole("option", { name: "JetBrains Mono" }),
    ).toBeVisible();
    expect(screen.getByRole("slider", { name: "Font size" })).toHaveValue("14");
    expect(screen.getByRole("slider", { name: "Line height" })).toHaveValue(
      "1.1",
    );
    expect(
      screen.getByRole("radiogroup", { name: "Cursor style" }),
    ).toBeVisible();
    expect(
      screen.getByRole("switch", { name: "Blinking cursor" }),
    ).toBeChecked();
  });

  it("lists installed fonts and warns when the saved one is gone", async () => {
    const api: SettingsApi = {
      saveProfile: vi.fn(async (profile) => profile),
      deleteProfile: vi.fn(async () => {}),
      saveSetting: vi.fn(async () => {}),
    };
    useSettingsStore.getState().setApi(api);
    useAppearanceStore.getState().setApi(api);
    useAppearanceStore.getState().hydrateFromBootstrap({
      appearance: {
        presetId: "graphite",
        terminal: { fontFamily: "Uninstalled Mono" },
      },
    });
    const user = userEvent.setup();

    render(<SettingsSheet />);
    await user.click(screen.getByRole("button", { name: /appearance/i }));

    const select = screen.getByRole("combobox", { name: "Terminal font" });
    expect(select).toHaveValue("Uninstalled Mono");
    expect(
      await screen.findByText(/Uninstalled Mono is not installed/),
    ).toBeVisible();

    await screen.findByRole("option", { name: "MesloLGS NF" });
    await user.selectOptions(select, "MesloLGS NF");
    await waitFor(() => {
      expect(api.saveSetting).toHaveBeenLastCalledWith(
        "appearance",
        expect.objectContaining({
          terminal: expect.objectContaining({ fontFamily: "MesloLGS NF" }),
        }),
      );
    });
    await waitFor(() => {
      expect(screen.queryByText(/is not installed/)).toBeNull();
    });
  });

  it("persists live terminal font and cursor choices", async () => {
    const api: SettingsApi = {
      saveProfile: vi.fn(async (profile) => profile),
      deleteProfile: vi.fn(async () => {}),
      saveSetting: vi.fn(async () => {}),
    };
    useSettingsStore.getState().setApi(api);
    useAppearanceStore.getState().setApi(api);
    const user = userEvent.setup();

    render(<SettingsSheet />);
    await user.click(screen.getByRole("button", { name: /appearance/i }));

    await user.selectOptions(
      screen.getByRole("combobox", { name: "Terminal font" }),
      "system-mono",
    );
    await waitFor(() => {
      expect(api.saveSetting).toHaveBeenLastCalledWith(
        "appearance",
        expect.objectContaining({
          terminal: expect.objectContaining({ fontFamily: "system-mono" }),
        }),
      );
    });

    fireEvent.change(screen.getByRole("slider", { name: "Font size" }), {
      target: { value: "16" },
    });
    await waitFor(() => {
      expect(api.saveSetting).toHaveBeenLastCalledWith(
        "appearance",
        expect.objectContaining({
          terminal: expect.objectContaining({ fontSize: 16 }),
        }),
      );
    });

    fireEvent.change(screen.getByRole("slider", { name: "Line height" }), {
      target: { value: "1.4" },
    });
    await waitFor(() => {
      expect(api.saveSetting).toHaveBeenLastCalledWith(
        "appearance",
        expect.objectContaining({
          terminal: expect.objectContaining({ lineHeight: 1.4 }),
        }),
      );
    });

    await user.click(screen.getByRole("radio", { name: "Bar" }));
    await waitFor(() => {
      expect(api.saveSetting).toHaveBeenLastCalledWith(
        "appearance",
        expect.objectContaining({
          terminal: expect.objectContaining({ cursorStyle: "bar" }),
        }),
      );
    });

    await user.click(
      screen.getByRole("switch", { name: "Blinking cursor" }),
    );
    await waitFor(() => {
      expect(api.saveSetting).toHaveBeenLastCalledWith(
        "appearance",
        expect.objectContaining({
          terminal: expect.objectContaining({ cursorBlink: false }),
        }),
      );
    });
  });
});

describe("SettingsSheet notifications", () => {
  it("stores when and about what to notify", async () => {
    await i18n.changeLanguage("en");
    const saveSetting = vi.fn(async () => {});
    useSettingsStore.getState().setApi({
      saveProfile: vi.fn(async (profile) => profile),
      deleteProfile: vi.fn(async () => {}),
      saveSetting,
    });
    useSettingsStore.getState().hydrateFromBootstrap({
      "notifications.mode": "sometimes",
    });
    useSettingsStore.setState({
      settingsOpen: true,
      settingsTab: "notifications",
    });
    const user = userEvent.setup();
    render(<SettingsSheet />);

    const unfocused = screen.getByRole("radio", { name: /not in focus/i });
    expect(unfocused).toHaveProperty("checked", true);
    await user.click(screen.getByRole("radio", { name: /always/i }));
    await user.click(screen.getByRole("checkbox", { name: /work finishes/i }));
    expect(saveSetting.mock.calls).toEqual([
      ["notifications.mode", "always"],
      ["notifications.finished", false],
    ]);

    await user.click(screen.getByRole("radio", { name: /^off/i }));
    expect(
      screen.getByRole("group", { name: /which events/i }),
    ).toHaveProperty("disabled", true);
  });
});

describe("SettingsSheet terminal", () => {
  const saveSetting = vi.fn(async () => {});

  beforeEach(async () => {
    await i18n.changeLanguage("en");
    saveSetting.mockClear();
    listEditors.mockReset().mockResolvedValue(["phpstorm", "vscode", "system"]);
    useSettingsStore.getState().setApi({
      saveProfile: vi.fn(async (profile) => profile),
      deleteProfile: vi.fn(async () => {}),
      saveSetting,
    });
    vi.spyOn(navigator, "platform", "get").mockReturnValue("MacIntel");
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Macintosh");
  });
  afterEach(() => vi.restoreAllMocks());

  const show = (settings: Record<string, unknown>) => {
    useSettingsStore.getState().hydrateFromBootstrap(settings);
    useSettingsStore.setState({ settingsOpen: true, settingsTab: "terminal" });
    render(<SettingsSheet />);
  };

  it("offers what Claude Code needs on Windows, too", () => {
    vi.spyOn(navigator, "platform", "get").mockReturnValue("Win32");
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Windows NT");
    show({});
    expect(screen.getByRole("button", { name: /Claude Code/ })).toBeVisible();
  });

  it("stores what opens files and what the Option key does", async () => {
    show({ "terminal.optionAsMeta": "right", "files.editor": "notepad" });
    const user = userEvent.setup();
    const editor = await screen.findByRole("combobox", { name: /open files/i });
    // Unknown values fall back to the first editor and to typing characters.
    await waitFor(() => expect(editor).toHaveValue("vscode"));
    expect(
      screen.getByRole("radio", { name: /types characters/i }),
    ).toHaveProperty("checked", true);

    await user.selectOptions(editor, "PhpStorm");
    await user.click(screen.getByRole("radio", { name: /the left one/i }));
    expect(saveSetting.mock.calls).toEqual([
      ["files.editor", "phpstorm"],
      ["terminal.optionAsMeta", "left"],
    ]);
    expect(editor).toHaveValue("phpstorm");
  });

  it.each([
    ["MacIntel", "Macintosh"],
    ["Win32", "Windows NT"],
  ])("lets the computer sleep when the user wants that on %s", async (platform, agent) => {
    vi.spyOn(navigator, "platform", "get").mockReturnValue(platform);
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue(agent);
    show({});
    const awake = screen.getByRole("checkbox", { name: /keep the computer awake/i });
    expect(awake).toBeChecked();
    // Only Windows ends this by itself on battery.
    expect(screen.queryByText(/on battery/i) !== null).toBe(platform === "Win32");
    await userEvent.setup().click(awake);
    expect(saveSetting.mock.calls).toEqual([["system.keepAwake", false]]);
    await waitFor(() => expect(awake).not.toBeChecked());
  });

  it("does not offer to keep a Linux computer awake", () => {
    vi.spyOn(navigator, "platform", "get").mockReturnValue("Linux x86_64");
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue("X11; Linux x86_64");
    show({});
    expect(screen.queryByRole("checkbox")).toBeNull();
  });

  it("uses what is installed when the chosen editor is gone", async () => {
    show({ "files.editor": "zed" });
    const editor = await screen.findByRole("combobox", { name: /open files/i });
    await waitFor(() => expect(editor).toHaveValue("vscode"));
    expect(screen.queryByRole("option", { name: "Zed" })).toBeNull();
  });
});
