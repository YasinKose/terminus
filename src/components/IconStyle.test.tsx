import { act, render } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { IconStyle } from "./IconStyle";
import { XIcon } from "./icons";

afterEach(() => vi.unstubAllGlobals());

it("draws thicker lines on a screen with large pixels", () => {
  let changed = () => undefined as void;
  let matches = true;
  vi.stubGlobal("matchMedia", () => ({
    get matches() {
      return matches;
    },
    addEventListener: (_: string, listener: () => void) => {
      changed = listener;
    },
    removeEventListener: () => undefined,
  }));
  const { container } = render(
    <IconStyle>
      <XIcon />
    </IconStyle>,
  );
  const drawn = () => container.querySelector("path")?.getAttribute("d");
  const thin = drawn();
  expect(container.querySelector("svg")).toHaveAttribute("width", "1em");

  matches = false;
  act(() => changed());
  expect(drawn()).not.toBe(thin);
});
