import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useSettingsStore } from "@/features/settings/settingsStore";
import { useTerminalStore } from "@/features/terminal/terminalStore";
import type { DownloadProgress, UpdatesApi } from "@/lib/tauri/updates";
import { UpdateHost } from "./UpdateHost";
import { UpdateSettings } from "./UpdateSettings";
import { resetUpdateStoreForTests, useUpdateStore } from "./updateStore";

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
