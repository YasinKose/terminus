import { render, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { useOverlays } from "@/components/ui/overlay-mark";
import { useUiStore } from "@/features/ui/uiStore";
import { NotificationHost } from "./NotificationHost";

const openTerminal = vi.hoisted(() => vi.fn(async (_id: string) => undefined));
vi.mock("./openTerminal", () => ({ openTerminal }));

const openItsQuestion = vi.hoisted(() => vi.fn(async (_id: string) => {}));
vi.mock("@/features/agents/openQuestions", () => ({ openItsQuestion }));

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
  useUiStore.setState({ finderOpen: false, previewed: null, questions: null }),
);

it("goes to the terminal of a notification, not to what is looked for", async () => {
  render(<NotificationHost />);
  await waitFor(() => expect(listeners.has("notification-opened")).toBe(true));
  useUiStore.setState({
    finderOpen: true,
    previewed: "looked-at",
    questions: { first: "other" },
  });
  useOverlays.setState({ isNavigating: true });
  let open = () => {};
  openTerminal.mockReturnValue(
    new Promise<undefined>((resolve) => {
      open = () => resolve(undefined);
    }),
  );
  listeners.get("notification-opened")!({ payload: "asks" });
  expect(openTerminal).toHaveBeenCalledExactlyOnceWith("asks");
  expect(useOverlays.getState().isNavigating).toBe(false);
  // It takes over from the other one at once: what was there before does not
  // get the keyboard in between.
  expect(useUiStore.getState()).toMatchObject({
    finderOpen: false,
    previewed: "asks",
    questions: null,
  });
  // What it asks comes over its terminal.
  expect(openItsQuestion).toHaveBeenCalledExactlyOnceWith("asks");
  open();
  await waitFor(() => expect(useUiStore.getState().previewed).toBeNull());
});
