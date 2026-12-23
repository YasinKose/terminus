import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { StateMark } from "@/features/sessions/StateMark";
import type { WorkState } from "@/features/sessions/rowState";
import { DotMark } from "./DotMark";

const lit = (container: HTMLElement) =>
  container.querySelectorAll("path")[1]?.getAttribute("d");

describe("DotMark", () => {
  it("leaves it to the words beside it to be read out", () => {
    const { container } = render(<DotMark shape="check" />);
    expect(container.firstChild).toHaveAttribute("aria-hidden", "true");
  });

  it("runs a light around the square only while something works", () => {
    const { container, rerender } = render(<DotMark shape="working" />);
    expect(container.querySelector(".dot-mark-light")).not.toBeNull();
    expect(lit(container)).toBeUndefined();

    rerender(<DotMark shape="check" />);
    expect(container.querySelector(".dot-mark-light")).toBeNull();
    expect(lit(container)).toMatch(/^M/);
  });

  it("tells by the drawing alone what the user has to know apart", () => {
    const states: WorkState[] = [
      "blocked",
      "failed",
      "notice",
      "finished",
      "unread",
      "quiet",
      "unknown",
      "exited",
    ];
    const drawn = states.map((state) =>
      lit(render(<StateMark state={state} />).container),
    );
    expect(new Set(drawn).size).toBe(states.length);
  });
});
