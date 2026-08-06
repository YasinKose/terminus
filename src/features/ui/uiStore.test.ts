import { beforeEach, describe, expect, it } from "vitest";
import { useUiStore } from "./uiStore";

describe("uiStore focusedPanes", () => {
  beforeEach(() => {
    useUiStore.setState({ focusedPanes: {} });
  });

  it("toggleFocusedPane focuses a pane and toggles it back off", () => {
    useUiStore.getState().toggleFocusedPane("ws-1", "pane-a");
    expect(useUiStore.getState().focusedPanes["ws-1"]).toBe("pane-a");

    useUiStore.getState().toggleFocusedPane("ws-1", "pane-a");
    expect(useUiStore.getState().focusedPanes["ws-1"]).toBeNull();
  });

  it("toggleFocusedPane on another pane moves focus to it", () => {
    useUiStore.getState().toggleFocusedPane("ws-1", "pane-a");
    useUiStore.getState().toggleFocusedPane("ws-1", "pane-b");
    expect(useUiStore.getState().focusedPanes["ws-1"]).toBe("pane-b");
  });

  it("keeps focus state independent per workspace", () => {
    useUiStore.getState().toggleFocusedPane("ws-1", "pane-a");
    useUiStore.getState().toggleFocusedPane("ws-2", "pane-b");
    useUiStore.getState().toggleFocusedPane("ws-2", "pane-b");
    expect(useUiStore.getState().focusedPanes["ws-1"]).toBe("pane-a");
    expect(useUiStore.getState().focusedPanes["ws-2"]).toBeNull();
  });

  it("setFocusedPane(null) clears focus", () => {
    useUiStore.getState().setFocusedPane("ws-1", "pane-a");
    useUiStore.getState().setFocusedPane("ws-1", null);
    expect(useUiStore.getState().focusedPanes["ws-1"]).toBeNull();
  });

  it("clearFocusedPanes removes entries only for the given workspaces", () => {
    useUiStore.getState().setFocusedPane("ws-1", "pane-a");
    useUiStore.getState().setFocusedPane("ws-2", "pane-b");
    useUiStore.getState().clearFocusedPanes(["ws-1"]);
    expect(useUiStore.getState().focusedPanes["ws-1"]).toBeUndefined();
    expect(useUiStore.getState().focusedPanes["ws-2"]).toBe("pane-b");
  });
});
