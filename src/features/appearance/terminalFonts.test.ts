import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FontsApi } from "@/lib/tauri/fonts";
import {
  loadTerminalFont,
  parseTerminalFontFamily,
  terminalFontStack,
} from "./terminalFonts";

describe("parseTerminalFontFamily", () => {
  it("keeps installed family names and migrates ids from older versions", () => {
    expect(parseTerminalFontFamily(" MesloLGS NF ")).toBe("MesloLGS NF");
    expect(parseTerminalFontFamily("jetbrains-mono")).toBe("jetbrains-mono");
    expect(parseTerminalFontFamily("sf-mono")).toBe("system-mono");
    expect(parseTerminalFontFamily("menlo")).toBe("Menlo");
    expect(parseTerminalFontFamily("constructor")).toBe("constructor");
  });

  it("rejects names that could break out of the CSS string", () => {
    for (const value of [null, 4, "", "  ", 'A"; x', "A\\", "A\nB", "x".repeat(129)]) {
      expect(parseTerminalFontFamily(value)).toBeNull();
    }
  });
});

describe("terminalFontStack", () => {
  it("puts the chosen font first and falls back to the bundled one", () => {
    expect(terminalFontStack("MesloLGS NF")).toMatch(
      /^"MesloLGS NF", "JetBrains Mono Variable", ui-monospace, /,
    );
    expect(terminalFontStack("jetbrains-mono")).toMatch(
      /^"JetBrains Mono Variable", ui-monospace, /,
    );
    expect(terminalFontStack("system-mono")).toMatch(/^ui-monospace, /);
  });

  it("keeps Nerd Font icon fallbacks and lists every family once", () => {
    for (const family of ["jetbrains-mono", "system-mono", "MesloLGS NF"]) {
      const families = terminalFontStack(family).split(", ");
      expect(families).toContain('"Symbols Nerd Font Mono"');
      expect(families).toContain('"MesloLGS NF"');
      expect(families.at(-1)).toBe("monospace");
      expect(new Set(families).size).toBe(families.length);
    }
  });
});

describe("loadTerminalFont", () => {
  const added: unknown[] = [];

  beforeEach(() => {
    added.length = 0;
    vi.stubGlobal(
      "FontFace",
      class {
        constructor(
          readonly family: string,
          readonly data: ArrayBuffer,
          readonly descriptors: FontFaceDescriptors,
        ) {}
        load() {
          return Promise.resolve(this);
        }
      },
    );
    Object.defineProperty(document, "fonts", {
      configurable: true,
      value: { add: (face: unknown) => added.push(face) },
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    Reflect.deleteProperty(document, "fonts");
  });

  function createApi(font: Awaited<ReturnType<FontsApi["resolveTerminalFont"]>>) {
    return {
      listTerminalFonts: vi.fn(async () => []),
      resolveTerminalFont: vi.fn(async () => font),
      readTerminalFontFace: vi.fn(async () => new ArrayBuffer(4)),
    } satisfies FontsApi;
  }

  it("registers every face the web view cannot see, only once", async () => {
    const api = createApi({
      family: "Hidden Mono",
      source: "data",
      faces: [
        { weight: 400, italic: false },
        { weight: 700, italic: true },
      ],
    });

    expect(await loadTerminalFont("Hidden Mono", api)).toBe(true);
    expect(await loadTerminalFont("Hidden Mono", api)).toBe(true);

    expect(api.resolveTerminalFont).toHaveBeenCalledTimes(1);
    expect(added).toEqual([
      expect.objectContaining({
        family: "Hidden Mono",
        descriptors: { weight: "400", style: "normal" },
      }),
      expect.objectContaining({
        descriptors: { weight: "700", style: "italic" },
      }),
    ]);
  });

  it("does not read bytes for fonts the web view already has", async () => {
    const api = createApi({ family: "Visible Mono", source: "webView", faces: [] });
    expect(await loadTerminalFont("Visible Mono", api)).toBe(true);
    expect(api.readTerminalFontFace).not.toHaveBeenCalled();
    expect(added).toEqual([]);
  });

  it("reports a font that is not installed and never asks for built-ins", async () => {
    const api = createApi(null);
    expect(await loadTerminalFont("Gone Mono", api)).toBe(false);
    expect(await loadTerminalFont("system-mono", api)).toBe(true);
    expect(api.resolveTerminalFont).toHaveBeenCalledTimes(1);
  });
});
