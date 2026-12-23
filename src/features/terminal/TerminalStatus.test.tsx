import { act, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import { useAttentionStore } from "@/features/notifications/attention";
import { useTerminalStore } from "./terminalStore";
import { TerminalStatus } from "./TerminalStatus";

const shape = () =>
  screen
    .getByTestId("terminal-status")
    .querySelector("[data-shape]")
    ?.getAttribute("data-shape");

describe("TerminalStatus", () => {
  beforeEach(() => {
    useTerminalStore.setState({ sessions: {} });
    useAttentionStore.setState({ waiting: {}, programs: {} });
    useTerminalStore.getState().ensureSession("t1", "p1");
    useTerminalStore.getState().markRunning("t1", "/shop");
  });

  it("shows what the list shows: the program, before its output", () => {
    render(<TerminalStatus sessionId="t1" title="Shell" />);
    expect(shape()).toBe("dash");

    act(() => {
      const { sessions } = useTerminalStore.getState();
      useTerminalStore.setState({
        sessions: { t1: { ...sessions.t1!, activity: "active" } },
      });
    });
    expect(screen.getByRole("img", { name: "Producing output" })).toBeVisible();

    act(() =>
      useAttentionStore.setState({
        programs: { t1: { state: "working", message: null, since: 1 } },
      }),
    );
    expect(shape()).toBe("working");
    expect(screen.getByRole("img", { name: "Working" })).toBeVisible();

    act(() => useAttentionStore.setState({ waiting: { t1: "blocked" } }));
    expect(shape()).toBe("exclamation");
  });

  it("keeps the mark and the title apart when the caller sets a layout class", () => {
    render(
      <TerminalStatus
        sessionId="t1"
        title="Shell"
        className="min-w-0 flex-1"
      />,
    );

    expect(screen.getByTestId("terminal-status")).toHaveClass(
      "inline-flex",
      "gap-2",
      "flex-1",
    );
  });
});
