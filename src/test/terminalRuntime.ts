import { vi } from "vitest";
import {
  getDefaultTerminalRuntimeRegistry,
  type TerminalAdapter,
} from "@/features/terminal/runtime";

/**
 * A running terminal without xterm, which jsdom cannot draw. `focus` is what
 * giving it the keyboard does, and `more` what else it can. Ends with
 * `resetDefaultTerminalRuntimeRegistryForTests`.
 */
export function stubTerminal(
  id: string,
  focus: () => void,
  more: Partial<TerminalAdapter> = {},
): void {
  getDefaultTerminalRuntimeRegistry(() => ({
    open: vi.fn(),
    write: vi.fn(),
    focus,
    fit: vi.fn(),
    dispose: vi.fn(),
    ...more,
  }))
    .acquire(id)
    .attach(document.createElement("div"));
}
