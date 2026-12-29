import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SettingsApi } from "@/lib/tauri/settings";
import {
  DEFAULT_SHORTCUTS,
} from "./shortcutModel";
import { useSettingsStore } from "./settingsStore";

describe("settingsStore", () => {
  beforeEach(() => {
    useSettingsStore.setState({
      shortcuts: { ...DEFAULT_SHORTCUTS },
      shortcutRecording: false,
      settingsOpen: false,
      settingsTab: "shortcuts",
      zenMode: false,
      confirmTerminalClose: true,
      confirmWorkspaceClose: true,
    });
  });

  it("hydrates shortcuts from bootstrap", () => {
    useSettingsStore.getState().hydrateFromBootstrap({
      shortcuts: {
        commandPalette: {
          key: "p",
          meta: true,
          ctrl: false,
          alt: false,
          shift: false,
        },
      },
    });
    expect(useSettingsStore.getState().shortcuts.commandPalette.key).toBe("p");
  });

  it("hydrates terminal and workspace close confirmations independently", () => {
    useSettingsStore.getState().hydrateFromBootstrap({
      "confirmClose.stopOrClose": false,
      "confirmClose.stopOrCloseWorkspace": true,
    });

    expect(useSettingsStore.getState().confirmTerminalClose).toBe(false);
    expect(useSettingsStore.getState().confirmWorkspaceClose).toBe(true);

    useSettingsStore.getState().hydrateFromBootstrap({
      "confirmClose.stopOrCloseWorkspace": false,
    });
    expect(useSettingsStore.getState().confirmTerminalClose).toBe(true);
    expect(useSettingsStore.getState().confirmWorkspaceClose).toBe(false);
  });

  it("asks again when a question was turned off before it offered to stop", () => {
    useSettingsStore.getState().hydrateFromBootstrap({
      "confirmClose.terminal": false,
      "confirmClose.workspace": false,
    });

    expect(useSettingsStore.getState().confirmTerminalClose).toBe(true);
    expect(useSettingsStore.getState().confirmWorkspaceClose).toBe(true);
  });

  it("keeps the computer awake until the user turns it off", async () => {
    const saveSetting = vi.fn(async () => {});
    useSettingsStore.getState().setApi({
      saveProfile: vi.fn(async (p) => p),
      deleteProfile: vi.fn(async () => {}),
      saveSetting,
    });
    useSettingsStore.getState().hydrateFromBootstrap({});
    expect(useSettingsStore.getState().keepAwake).toBe(true);
    useSettingsStore.getState().hydrateFromBootstrap({ "system.keepAwake": false });
    expect(useSettingsStore.getState().keepAwake).toBe(false);

    await useSettingsStore.getState().setKeepAwake(true);
    expect(saveSetting).toHaveBeenCalledWith("system.keepAwake", true);
    expect(useSettingsStore.getState().keepAwake).toBe(true);
  });

  it("does not say that the computer stays awake when the system refuses", async () => {
    useSettingsStore.getState().setApi({
      saveProfile: vi.fn(async (p) => p),
      deleteProfile: vi.fn(async () => {}),
      saveSetting: vi.fn(async () => {
        throw new Error("refused");
      }),
    });
    useSettingsStore.getState().hydrateFromBootstrap({ "system.keepAwake": false });
    await expect(useSettingsStore.getState().setKeepAwake(true)).rejects.toThrow();
    expect(useSettingsStore.getState().keepAwake).toBe(false);
  });

  describe("the folders for the projects of Jira", () => {
    const SITE = "https://example.atlassian.net";
    const folders = () => useSettingsStore.getState().jiraFolders;
    const saveSetting = vi.fn<SettingsApi["saveSetting"]>(async () => {});

    beforeEach(() => {
      saveSetting.mockReset().mockResolvedValue(undefined);
      useSettingsStore.getState().setApi({
        saveProfile: vi.fn(async (p) => p),
        deleteProfile: vi.fn(async () => {}),
        saveSetting,
      });
      useSettingsStore.getState().hydrateFromBootstrap({});
    });

    it("are kept for each site and project, as ids only", async () => {
      const { setJiraFolder } = useSettingsStore.getState();
      await setJiraFolder(SITE, "ABC", "shop");
      await setJiraFolder(`${SITE.toUpperCase()}/`, "XYZ", "api");
      await setJiraFolder("https://other.atlassian.net", "ABC", "other");
      const all = {
        [`${SITE}/ABC`]: "shop",
        [`${SITE}/XYZ`]: "api",
        "https://other.atlassian.net/ABC": "other",
      };
      expect(folders()).toEqual(all);
      expect(saveSetting).toHaveBeenLastCalledWith("jira.folders", all);

      await setJiraFolder(SITE, "ABC", "web");
      expect(folders()[`${SITE}/ABC`]).toBe("web");
      useSettingsStore.getState().hydrateFromBootstrap({ "jira.folders": all });
      expect(folders()).toEqual(all);
    });

    it("are all kept when they are chosen right after each other", async () => {
      const saves: Array<{ value: unknown; finish: () => void }> = [];
      saveSetting.mockImplementation(
        (_key, value) =>
          new Promise((finish) => saves.push({ value, finish })),
      );
      const { setJiraFolder } = useSettingsStore.getState();
      const first = setJiraFolder(SITE, "ABC", "shop");
      const second = setJiraFolder(SITE, "XYZ", "api");
      await vi.waitFor(() => expect(saves).toHaveLength(1));
      saves[0].finish();
      await first;
      await vi.waitFor(() => expect(saves).toHaveLength(2));
      saves[1].finish();
      await second;
      const all = { [`${SITE}/ABC`]: "shop", [`${SITE}/XYZ`]: "api" };
      expect(saves[1].value).toEqual(all);
      expect(folders()).toEqual(all);
    });

    it("are still kept after one that could not be saved", async () => {
      saveSetting.mockRejectedValueOnce(new Error("refused"));
      const { setJiraFolder } = useSettingsStore.getState();
      const first = setJiraFolder(SITE, "ABC", "shop");
      const second = setJiraFolder(SITE, "XYZ", "api");
      await expect(first).rejects.toThrow("refused");
      await second;
      expect(folders()).toEqual({ [`${SITE}/XYZ`]: "api" });
    });

    it("are not remembered when they could not be saved", async () => {
      saveSetting.mockRejectedValue(new Error("refused"));
      const { setJiraFolder } = useSettingsStore.getState();
      await expect(setJiraFolder(SITE, "ABC", "shop")).rejects.toThrow();
      expect(folders()).toEqual({});
    });

    it.each([[null], ["shop"], [["shop"]], [{ a: 1, b: null, c: "" }]])(
      "are none when %j was saved",
      (saved) => {
        useSettingsStore
          .getState()
          .hydrateFromBootstrap({ "jira.folders": saved });
        expect(folders()).toEqual({});
      },
    );
  });

  describe("the codes of the projects of Jira", () => {
    const SITE = "https://example.atlassian.net";
    const OTHER = "https://other.atlassian.net";
    const known = () => useSettingsStore.getState().jiraProjects;
    const note = (site: string, codes: string[]) =>
      useSettingsStore.getState().noteJiraProjects(site, codes);
    const saveSetting = vi.fn<SettingsApi["saveSetting"]>(async () => {});

    beforeEach(() => {
      saveSetting.mockReset().mockResolvedValue(undefined);
      useSettingsStore.getState().setApi({
        saveProfile: vi.fn(async (p) => p),
        deleteProfile: vi.fn(async () => {}),
        saveSetting,
      });
      useSettingsStore.getState().hydrateFromBootstrap({});
    });

    it("add up for one site, and are saved only when there is a new one", async () => {
      expect(known()).toBeNull();
      await note(SITE, ["WEB", "ABC", "ABC"]);
      await note(SITE, ["ABC"]);
      await note(SITE, []);
      expect(saveSetting).toHaveBeenCalledTimes(1);
      await note(SITE, ["XYZ"]);
      const all = { site: SITE, codes: ["WEB", "ABC", "XYZ"] };
      expect(known()).toEqual(all);
      expect(saveSetting).toHaveBeenLastCalledWith("jira.projects", all);
      useSettingsStore.getState().hydrateFromBootstrap({ "jira.projects": all });
      expect(known()).toEqual(all);
    });

    it("begin anew for another site", async () => {
      await note(SITE, ["ABC"]);
      await note(OTHER, ["XYZ"]);
      expect(known()).toEqual({ site: OTHER, codes: ["XYZ"] });
    });

    it("are known although they could not be saved", async () => {
      saveSetting.mockRejectedValueOnce(new Error("refused"));
      await expect(note(SITE, ["ABC"])).rejects.toThrow("refused");
      expect(known()).toEqual({ site: SITE, codes: ["ABC"] });
      // So that they are there after a restart, too.
      await note(SITE, ["ABC"]);
      expect(saveSetting).toHaveBeenCalledTimes(2);
    });
  });

  it("hydrates and persists the application language", async () => {
    const api: SettingsApi = {
      saveProfile: vi.fn(async (p) => p),
      deleteProfile: vi.fn(async () => {}),
      saveSetting: vi.fn(async () => {}),
    };
    useSettingsStore.getState().setApi(api);

    const state = useSettingsStore.getState() as unknown as {
      language?: string;
      hydrateFromBootstrap: (settings: Record<string, unknown>) => void;
      setLanguage?: (language: "en" | "tr") => Promise<void>;
    };
    state.hydrateFromBootstrap({ "ui.language": "tr" });

    expect(
      (useSettingsStore.getState() as unknown as { language?: string }).language,
    ).toBe("tr");
    expect(state.setLanguage).toBeTypeOf("function");

    await state.setLanguage?.("en");

    expect(api.saveSetting).toHaveBeenCalledWith("ui.language", "en");
    expect(
      (useSettingsStore.getState() as unknown as { language?: string }).language,
    ).toBe("en");
    expect(document.documentElement.lang).toBe("en");
  });

  it("persists the terminal close confirmation without changing workspace confirmation", async () => {
    const api: SettingsApi = {
      saveProfile: vi.fn(async (p) => p),
      deleteProfile: vi.fn(async () => {}),
      saveSetting: vi.fn(async () => {}),
    };
    useSettingsStore.getState().setApi(api);

    const setConfirmTerminalClose =
      useSettingsStore.getState().setConfirmTerminalClose;
    expect(setConfirmTerminalClose).toBeTypeOf("function");
    await setConfirmTerminalClose?.(false);

    expect(api.saveSetting).toHaveBeenCalledWith(
      "confirmClose.stopOrClose",
      false,
    );
    expect(useSettingsStore.getState().confirmTerminalClose).toBe(false);
    expect(useSettingsStore.getState().confirmWorkspaceClose).toBe(true);
  });

  it("persists the workspace close confirmation without changing terminal confirmation", async () => {
    const api: SettingsApi = {
      saveProfile: vi.fn(async (p) => p),
      deleteProfile: vi.fn(async () => {}),
      saveSetting: vi.fn(async () => {}),
    };
    useSettingsStore.getState().setApi(api);

    const setConfirmWorkspaceClose =
      useSettingsStore.getState().setConfirmWorkspaceClose;
    expect(setConfirmWorkspaceClose).toBeTypeOf("function");
    await setConfirmWorkspaceClose?.(false);

    expect(api.saveSetting).toHaveBeenCalledWith(
      "confirmClose.stopOrCloseWorkspace",
      false,
    );
    expect(useSettingsStore.getState().confirmWorkspaceClose).toBe(false);
    expect(useSettingsStore.getState().confirmTerminalClose).toBe(true);
  });

  it("refuses unmodified terminal keystrokes", async () => {
    const api: SettingsApi = {
      saveProfile: vi.fn(async (p) => p),
      deleteProfile: vi.fn(async () => {}),
      saveSetting: vi.fn(async () => {}),
    };
    useSettingsStore.getState().setApi(api);
    const result = await useSettingsStore.getState().setShortcut("newTerminal", {
      key: "a",
      meta: false,
      ctrl: false,
      alt: false,
      shift: false,
    });
    expect(result.ok).toBe(false);
    expect(api.saveSetting).not.toHaveBeenCalled();
  });

  it("persists valid shortcut", async () => {
    const api: SettingsApi = {
      saveProfile: vi.fn(async (p) => p),
      deleteProfile: vi.fn(async () => {}),
      saveSetting: vi.fn(async () => {}),
    };
    useSettingsStore.getState().setApi(api);
    const result = await useSettingsStore.getState().setShortcut("openSettings", {
      key: ";",
      meta: true,
      ctrl: false,
      alt: false,
      shift: false,
    });
    expect(result.ok).toBe(true);
    expect(api.saveSetting).toHaveBeenCalled();
    expect(useSettingsStore.getState().shortcuts.openSettings.key).toBe(";");
  });

  it("wants a key to hold for going through the terminals", async () => {
    const api: SettingsApi = {
      saveProfile: vi.fn(async (p) => p),
      deleteProfile: vi.fn(async () => {}),
      saveSetting: vi.fn(async () => {}),
    };
    useSettingsStore.getState().setApi(api);
    const { setShortcut } = useSettingsStore.getState();
    const f5 = { key: "f5", meta: false, ctrl: false, alt: false, shift: false };

    for (const chord of [f5, { ...f5, ctrl: true, shift: true }]) {
      expect(await setShortcut("switchTerminal", chord)).toEqual({
        ok: false,
        reason: expect.stringContaining("Shift is kept for going backwards"),
      });
    }
    expect(api.saveSetting).not.toHaveBeenCalled();
    expect(await setShortcut("switchTerminal", { ...f5, alt: true })).toEqual({
      ok: true,
    });
  });
});
