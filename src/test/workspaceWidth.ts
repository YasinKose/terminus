import { act } from "@testing-library/react";
import { vi } from "vitest";

/**
 * jsdom lays nothing out. Gives the space of terminals, editor, and side panel
 * a width, and a function that changes it. The Jira view takes all of it.
 */
export function stubWorkspaceWidth(initial: number): (width: number) => void {
  let current = initial;
  const observers = new Set<() => void>();
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(private readonly onResize: () => void) {}
      observe() {
        observers.add(this.onResize);
      }
      unobserve() {}
      disconnect() {
        observers.delete(this.onResize);
      }
    },
  );
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(
    function (this: HTMLElement) {
      return this.matches("#workspace-main, [data-jira]") ? current : 0;
    },
  );
  return (width) => {
    current = width;
    act(() => {
      for (const onResize of [...observers]) onResize();
    });
  };
}
