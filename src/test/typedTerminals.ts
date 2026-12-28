import { vi } from "vitest";
import { getDefaultTerminalRuntimeRegistry } from "@/features/terminal/runtime";

/**
 * From now on, every terminal that comes on screen has a field that takes the
 * keyboard as xterm does. Ends with
 * `resetDefaultTerminalRuntimeRegistryForTests`.
 */
export function stubTypedTerminals(): void {
  getDefaultTerminalRuntimeRegistry((id) => {
    const field = document.createElement("textarea");
    field.setAttribute("aria-label", `Terminal ${id}`);
    return {
      open: (parent) => {
        const screen = document.createElement("div");
        screen.className = "xterm";
        screen.append(field);
        parent.append(screen);
      },
      write: (_, onParsed) => onParsed?.(),
      focus: () => field.focus(),
      fit: vi.fn(),
      dispose: () => field.remove(),
    };
  });
}

/** Where the user would type into a terminal. */
export const typingIn = (id: string): HTMLElement | null =>
  document.querySelector(`textarea[aria-label="Terminal ${id}"]`);
