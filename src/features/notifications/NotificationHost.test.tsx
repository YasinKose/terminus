import { render, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { useUiStore } from "@/features/ui/uiStore";
import { NotificationHost } from "./NotificationHost";

const openTerminal = vi.hoisted(() => vi.fn(async (_id: string) => undefined));
vi.mock("./openTerminal", () => ({ openTerminal }));

const listeners = vi.hoisted(
  () => new Map<string, (event: { payload: string }) => void>(),
);
vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({
    onFocusChanged: async () => () => undefined,
    listen: async (
      name: string,
      listener: (event: { payload: string }) => void,
    ) => {
      listeners.set(name, listener);
      return () => undefined;
    },
    isFocused: async () => true,
    setBadgeCount: async () => undefined,
  }),
}));

afterEach(() =>
  useUiStore.setState({ finderOpen: false, previewed: null }),
);

it("goes to the terminal of a notification, not to what is looked for", async () => {
  render(<NotificationHost />);
  await waitFor(() => expect(listeners.has("notification-opened")).toBe(true));
  useUiStore.setState({ finderOpen: true, previewed: "looked-at" });
  let isFinding = true;
  openTerminal.mockImplementation(async () => {
    const { finderOpen, previewed } = useUiStore.getState();
    isFinding = finderOpen || previewed !== null;
  });
  listeners.get("notification-opened")!({ payload: "asks" });
  expect(openTerminal).toHaveBeenCalledExactlyOnceWith("asks");
  expect(isFinding).toBe(false);
});
