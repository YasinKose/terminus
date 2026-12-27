import { vi } from "vitest";
import { getDefaultTerminalRuntimeRegistry } from "@/features/terminal/runtime";

/**
 * A running terminal without xterm, which jsdom cannot draw. `focus` is what
 * giving it the keyboard does. Ends with
 * `resetDefaultTerminalRuntimeRegistryForTests`.
 */
export function stubTerminal(id: string, focus: () => void): void {
  getDefaultTerminalRuntimeRegistry(() => ({
    open: vi.fn(),
    write: vi.fn(),
    focus,
    fit: vi.fn(),
    dispose: vi.fn(),
  }))
    .acquire(id)
    .attach(document.createElement("div"));
}
