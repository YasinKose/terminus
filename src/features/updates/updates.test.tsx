import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { toast } from "sonner";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  resetEditorForTests,
  useEditorStore,
} from "@/features/editor/editorStore";
import { useProjectStore } from "@/features/projects/projectStore";
import { useSettingsStore } from "@/features/settings/settingsStore";
import { useTerminalStore } from "@/features/terminal/terminalStore";
import type { DownloadProgress, UpdatesApi } from "@/lib/tauri/updates";
import { closesSettled } from "@/stores/executeClose";
import { openUnsaved, stubEditorApi, textOf } from "@/test/unsavedFiles";
import { UpdateHost } from "./UpdateHost";
import { UpdateSettings } from "./UpdateSettings";
import { resetUpdateStoreForTests, useUpdateStore } from "./updateStore";

vi.mock("@/stores/executeClose", async (original) => ({
  ...(await original<object>()),
  closesSettled: vi.fn(async () => undefined),
}));

function createApi(installable = true) {
  const api = {
    currentVersion: vi.fn(async () => "1.0.0"),
    check: vi.fn(async () => ({
      currentVersion: "1.0.0",
      available: { version: "1.1.0", installable },
    })),
    download: vi.fn(async (onProgress: (p: DownloadProgress) => void) => {
      onProgress({ downloaded: 5, total: 10 });
    }),
    install: vi.fn(async () => undefined),
  } satisfies UpdatesApi;
  useUpdateStore.getState().setApi(api);
  return api;
}

describe("updates", () => {
  beforeEach(() => {
    resetUpdateStoreForTests();
    useSettingsStore.setState({ automaticUpdateCheck: true });
    useTerminalStore.setState({ sessions: {} });
  });

  it("checks at startup without opening a dialog or downloading", async () => {
    const api = createApi();
    render(<UpdateHost />);
    await waitFor(() =>
      expect(useUpdateStore.getState().phase).toBe("available"),
    );
    expect(screen.queryByTestId("update-dialog")).toBeNull();
    expect(api.download).not.toHaveBeenCalled();
  });

  it("does not check at startup when that is turned off", async () => {
    const api = createApi();
    useSettingsStore.setState({ automaticUpdateCheck: false });
    render(<UpdateHost />);
    await act(async () => undefined);
    expect(api.check).not.toHaveBeenCalled();
  });

  it("downloads first and installs only after a second confirmation", async () => {
    const api = createApi();
    useTerminalStore.getState().ensureSession("t1", "p1");
    useTerminalStore.getState().markRunning("t1", "/w");
    render(<UpdateHost />);
    await waitFor(() =>
      expect(useUpdateStore.getState().phase).toBe("available"),
    );
    act(() => useUpdateStore.getState().setDialogOpen(true));

    fireEvent.click(screen.getByRole("button", { name: "Download" }));
    const install = await screen.findByRole("button", {
      name: "Install and restart",
    });
    expect(screen.getByText(/ends 1 terminal\b/)).toBeInTheDocument();
    expect(api.install).not.toHaveBeenCalled();

    fireEvent.click(install);
    await waitFor(() => expect(api.install).toHaveBeenCalledTimes(1));
    act(() => useUpdateStore.getState().setDialogOpen(false));
    expect(screen.getByTestId("update-dialog")).toBeInTheDocument();
  });

  describe("with text that is not saved", () => {
    const write = vi.fn();
    const press = (name: string) =>
      fireEvent.click(screen.getByRole("button", { name }));
    const question = () => screen.queryByTestId("unsaved-dialog");

    /** Up to the button that installs. */
    async function prepare() {
      const api = createApi();
      await useUpdateStore.getState().check();
      await useUpdateStore.getState().download();
      render(<UpdateHost />);
      const [id] = await openUnsaved("shop", "a.ts");
      return { api, id: id! };
    }

    beforeEach(() => {
      resetEditorForTests();
      write
        .mockReset()
        .mockResolvedValue({ kind: "saved", version: "v2", stamp: "s2" });
      stubEditorApi({ write });
      useProjectStore.setState({ activeProjectId: "shop" });
    });
    afterEach(() => {
      resetEditorForTests();
      useProjectStore.setState({ activeProjectId: null });
    });

    it("asks first, and installs nothing after Cancel", async () => {
      const { api, id } = await prepare();
      press("Install and restart");
      expect(question()).toBeVisible();
      expect(screen.getByRole("listitem")).toHaveTextContent("a.ts");
      press("Cancel");
      expect(question()).toBeNull();
      expect(screen.getByTestId("update-dialog")).toBeVisible();
      expect(useUpdateStore.getState().phase).toBe("ready");
      expect(api.install).not.toHaveBeenCalled();
      expect(textOf(id)).toMatch(/mine$/);
      press("Install and restart");
      expect(question()).toBeVisible();
    });

    it.each(["Save", "Discard"])("installs after %s", async (answer) => {
      const { api } = await prepare();
      press("Install and restart");
      press(answer);
      await waitFor(() => expect(api.install).toHaveBeenCalledOnce());
      expect(write).toHaveBeenCalledTimes(answer === "Save" ? 1 : 0);
      expect(question()).toBeNull();
    });

    it("keeps the text when installing fails after Discard", async () => {
      const { api, id } = await prepare();
      api.install.mockRejectedValueOnce({ message: "read-only folder" });
      press("Install and restart");
      press("Discard");
      expect(await screen.findByRole("alert")).toHaveTextContent(
        "read-only folder",
      );
      expect(textOf(id)).toMatch(/mine$/);
      press("Install and restart");
      expect(question()).toBeVisible();
    });

    it("installs nothing when a save fails", async () => {
      vi.spyOn(toast, "error").mockReset().mockReturnValue("");
      const { api } = await prepare();
      write.mockRejectedValue(new Error("disk full"));
      press("Install and restart");
      press("Save");
      await waitFor(() => expect(question()).toBeNull());
      expect(toast.error).toHaveBeenCalledOnce();
      expect(screen.getByTestId("update-dialog")).toBeVisible();
      expect(api.install).not.toHaveBeenCalled();
    });

    it("names no file that goes with its project, but asks when that stays", async () => {
      const { api, id } = await prepare();
      const closing = { projectId: "shop", givenUp: [id] };
      useEditorStore.setState({ closing: [closing] });
      let end = () => {};
      vi.mocked(closesSettled).mockReturnValueOnce(
        new Promise((resolve) => (end = resolve)),
      );
      press("Install and restart");
      expect(question()).toBeNull();
      expect(useUpdateStore.getState().phase).toBe("installing");
      // It could not be closed.
      useEditorStore.setState({ closing: [] });
      await act(async () => end());
      expect(api.install).not.toHaveBeenCalled();
      expect(useUpdateStore.getState().phase).toBe("ready");
      expect(screen.getByRole("listitem")).toHaveTextContent("a.ts");
      press("Discard");
      await waitFor(() => expect(api.install).toHaveBeenCalledOnce());
    });

    it("asks about what was changed since as well", async () => {
      const { api } = await prepare();
      press("Install and restart");
      await act(() => openUnsaved("shop", "b.ts"));
      expect(screen.getAllByRole("listitem")).toHaveLength(1);
      press("Discard");
      expect(screen.getByRole("listitem")).toHaveTextContent("b.ts");
      expect(api.install).not.toHaveBeenCalled();
      press("Discard");
      await waitFor(() => expect(api.install).toHaveBeenCalledOnce());
    });
  });

  it("keeps the update available and says why when a download fails", async () => {
    const api = createApi();
    api.download.mockRejectedValueOnce({ message: "signature mismatch" });
    await useUpdateStore.getState().check();
    useUpdateStore.getState().setDialogOpen(true);
    await useUpdateStore.getState().download();
    render(<UpdateHost />);
    expect(screen.getByRole("alert")).toHaveTextContent("signature mismatch");
    expect(useUpdateStore.getState().phase).toBe("available");
  });

  it("allows another try when installing fails", async () => {
    const api = createApi();
    api.install.mockRejectedValueOnce({ message: "read-only folder" });
    await useUpdateStore.getState().check();
    await useUpdateStore.getState().download();
    await useUpdateStore.getState().install();
    expect(useUpdateStore.getState()).toMatchObject({
      phase: "ready",
      error: "read-only folder",
    });
  });

  it("points to the release page when the copy cannot update itself", async () => {
    createApi(false);
    render(<UpdateHost />);
    await waitFor(() =>
      expect(useUpdateStore.getState().phase).toBe("available"),
    );
    act(() => useUpdateStore.getState().setDialogOpen(true));
    expect(screen.getByText(/releases\/latest/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Download" })).toBeNull();
  });

  it("checks from settings and reports the latest version", async () => {
    const api = createApi();
    api.check.mockResolvedValueOnce({
      currentVersion: "1.0.0",
      available: null,
    } as never);
    render(<UpdateSettings />);
    expect(await screen.findByText("Terminus 1.0.0")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Check now" }));
    expect(
      await screen.findByText("This is the latest version."),
    ).toBeInTheDocument();
  });
});
