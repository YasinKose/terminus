import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  __resetPaneLayoutDragForTests,
  beginPaneLayoutDrag,
  endPaneLayoutDrag,
  isPaneLayoutDragging,
  onPaneLayoutDragEnd,
} from "./paneLayoutDrag";

describe("paneLayoutDrag", () => {
  beforeEach(() => {
    __resetPaneLayoutDragForTests();
  });

  it("tracks nested begin/end and only notifies listeners when fully idle", () => {
    const onEnd = vi.fn();
    const unsub = onPaneLayoutDragEnd(onEnd);

    beginPaneLayoutDrag();
    beginPaneLayoutDrag();
    expect(isPaneLayoutDragging()).toBe(true);

    endPaneLayoutDrag();
    expect(isPaneLayoutDragging()).toBe(true);
    expect(onEnd).not.toHaveBeenCalled();

    endPaneLayoutDrag();
    expect(isPaneLayoutDragging()).toBe(false);
    expect(onEnd).toHaveBeenCalledTimes(1);

    unsub();
    beginPaneLayoutDrag();
    endPaneLayoutDrag();
    expect(onEnd).toHaveBeenCalledTimes(1);
  });

  it("ignores end when nothing is dragging", () => {
    const onEnd = vi.fn();
    onPaneLayoutDragEnd(onEnd);
    endPaneLayoutDrag();
    expect(onEnd).not.toHaveBeenCalled();
    expect(isPaneLayoutDragging()).toBe(false);
  });
});
