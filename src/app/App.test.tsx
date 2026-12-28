import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "./App";
import { useProjectStore } from "@/features/projects/projectStore";
import { useWorkspaceStore } from "@/features/workspaces/workspaceStore";
import { useRecoveryStore } from "@/features/settings/recoveryStore";
import { resetEditorForTests } from "@/features/editor/editorStore";
import { useUiStore } from "@/features/ui/uiStore";
import i18n from "@/i18n";
import {
  resetCloseRequestStoreForTests,
  useCloseRequestStore,
} from "@/stores/closeRequestStore";
import { openUnsaved, stubEditorApi } from "@/test/unsavedFiles";

type CloseHandler = (event: { preventDefault: () => void }) => Promise<void>;
const appWindow = vi.hoisted(() => ({
  onClose: null as CloseHandler | null,
  destroy: vi.fn(async () => undefined),
}));
vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({
    onCloseRequested: async (handler: CloseHandler) => {
      appWindow.onClose = handler;
      return () => undefined;
    },
    destroy: appWindow.destroy,
  }),
}));

const bootstrap = useProjectStore.getState().bootstrap;

describe("App", () => {
  beforeEach(async () => {
    await i18n.changeLanguage("en");
    useProjectStore.setState({
      projects: [],
      activeProjectId: null,
      bootstrapped: true,
      bootstrap,
    });
    useWorkspaceStore.setState({
      workspaces: [],
      activeWorkspaceId: null,
    });
    useRecoveryStore.setState({
      status: { kind: "idle" },
      busy: false,
      forceConfirmOpen: false,
      lastMessage: null,
    });
  });

  it("renders the empty project state", () => {
    render(<App autoBootstrap={false} />);
    expect(screen.getByRole("button", { name: /open project/i })).toBeVisible();
  });

  it("never offers to reload the page, which would lose unsaved text", () => {
    const { unmount } = render(<App autoBootstrap={false} />);
    const press = () => fireEvent.contextMenu(screen.getByRole("heading"));
    expect(press()).toBe(false);
    unmount();
    // Also when something went wrong, and while Terminus starts.
    act(() => {
      useRecoveryStore.setState({ status: { kind: "loading" } });
    });
    render(<App interceptWindowClose={false} />);
    expect(fireEvent.contextMenu(screen.getByRole("main"))).toBe(false);
  });

  it("rerenders the empty project state in Turkish", async () => {
    render(<App autoBootstrap={false} />);

    await i18n.changeLanguage("tr");

    expect(
      await screen.findByRole("button", { name: "Proje aç" }),
    ).toBeVisible();
    expect(
      screen.getByText("Yerel terminallerinizi proje, çalışma alanı ve bölmelere göre düzenleyin."),
    ).toBeVisible();
    expect(document.documentElement.lang).toBe("tr");
  });

  it("surfaces an unexpected bootstrap rejection as retryable recovery", async () => {
    useProjectStore.setState({
      bootstrapped: false,
      bootstrap: vi.fn().mockRejectedValue(
        new Error("unexpected bootstrap failure"),
      ),
    });

    render(<App interceptWindowClose={false} />);

    await waitFor(() =>
      expect(
        screen.getAllByText("unexpected bootstrap failure"),
      ).not.toHaveLength(0),
    );
    expect(useRecoveryStore.getState().status.kind).toBe("recoveryRequired");
  });

  describe("when the window is to be closed", () => {
    beforeEach(async () => {
      resetCloseRequestStoreForTests();
      resetEditorForTests();
      stubEditorApi();
      useUiStore.setState({ quitting: false });
      appWindow.onClose = null;
      appWindow.destroy.mockClear();
      render(<App autoBootstrap={false} />);
      await waitFor(() => expect(appWindow.onClose).not.toBeNull());
      await openUnsaved("shop", "a.ts");
    });

    /** Command + Q, or the red button. Gives whether the window stays. */
    async function quit(): Promise<boolean> {
      const preventDefault = vi.fn();
      await act(() => appWindow.onClose!({ preventDefault }));
      return preventDefault.mock.calls.length > 0;
    }
    const press = (name: string) =>
      userEvent.click(screen.getByRole("button", { name }));
    const unsaved = () => screen.queryByTestId("unsaved-dialog");

    it("keeps the answers when it is asked for twice", async () => {
      expect(await quit()).toBe(true);
      expect(unsaved()).toBeVisible();
      expect(await quit()).toBe(true);
      expect(screen.getAllByRole("alertdialog")).toHaveLength(1);
      await press("Discard");
      expect(screen.getByTestId("close-application-dialog")).toBeVisible();
      expect(await quit()).toBe(true);
      expect(unsaved()).toBeNull();
      await press("Quit");
      await waitFor(() => expect(appWindow.destroy).toHaveBeenCalledOnce());
      expect(await quit()).toBe(false);
    });

    it("asks nothing that can no longer be answered while it is closing", async () => {
      useUiStore.setState({ quitting: true });
      expect(await quit()).toBe(true);
      expect(useCloseRequestStore.getState().request).toBeNull();
      expect(screen.queryByRole("alertdialog")).toBeNull();
    });
  });
});
