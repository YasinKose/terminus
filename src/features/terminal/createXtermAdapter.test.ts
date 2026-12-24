import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  DEFAULT_APPEARANCE,
  terminalPresentationFromAppearance,
} from "@/features/appearance/presets";
import { createLiveXtermAdapter } from "./createXtermAdapter";

const xtermHarness = vi.hoisted(() => ({
  terminals: [] as Array<{
    options: Record<string, unknown>;
    cols: number;
    rows: number;
    keyHandler: ((event: KeyboardEvent) => boolean) | null;
    selection: string;
    clearSelection: () => void;
    paste: (text: string) => void;
    modes: { mouseTrackingMode: string; bracketedPasteMode: boolean };
    unicode: { activeVersion: string };
    clearTextureAtlas: () => void;
  }>,
  fitCalls: 0,
  inputs: [] as string[],
  openWebUrl: vi.fn(),
  openFile: vi.fn(),
  copyText: vi.fn(),
  clickLink: null as null | ((event: MouseEvent, url: string) => void),
  hoverLink: null as null | ((event: MouseEvent, url: string) => void),
  leaveLink: null as null | (() => void),
  findNext: vi.fn(),
  findPrevious: vi.fn(),
  oscHandlers: new Map<number, (data: string) => boolean>(),
  fullReset: null as null | (() => boolean),
}));

vi.mock("@xterm/xterm", () => ({
  Terminal: class {
    options: Record<string, unknown>;
    cols = 80;
    rows = 24;
    keyHandler: ((event: KeyboardEvent) => boolean) | null = null;
    selection = "";
    clearSelection = vi.fn(() => {
      this.selection = "";
    });
    paste = vi.fn();
    modes = { mouseTrackingMode: "none", bracketedPasteMode: false };
    buffer = { active: { type: "normal" } };
    unicode = { activeVersion: "6" };
    clearTextureAtlas = vi.fn();
    parser = {
      registerOscHandler: (code: number, handler: (data: string) => boolean) => {
        xtermHarness.oscHandlers.set(code, handler);
        return { dispose: vi.fn() };
      },
      registerEscHandler: (_id: unknown, handler: () => boolean) => {
        xtermHarness.fullReset = handler;
        return { dispose: vi.fn() };
      },
    };

    constructor(options: Record<string, unknown>) {
      this.options = options;
      xtermHarness.terminals.push(this);
    }

    loadAddon() {}
    element?: HTMLElement;
    open(parent: HTMLElement) {
      this.element = document.createElement("div");
      this.element.innerHTML = '<div class="xterm-screen"></div>';
      parent.append(this.element);
    }
    write() {}
    focus() {}
    input(data: string) {
      xtermHarness.inputs.push(data);
    }
    dispose() {}
    onData() {
      return { dispose: vi.fn() };
    }
    onTitleChange() {
      return { dispose: vi.fn() };
    }
    onBell() {
      return { dispose: vi.fn() };
    }
    registerLinkProvider() {
      return { dispose: vi.fn() };
    }
    attachCustomKeyEventHandler(handler: (event: KeyboardEvent) => boolean) {
      this.keyHandler = handler;
    }
    hasSelection() {
      return this.selection.length > 0;
    }
    getSelection() {
      return this.selection;
    }
  },
}));

vi.mock("@xterm/addon-fit", () => ({
  FitAddon: class {
    fit() {
      xtermHarness.fitCalls += 1;
    }
  },
}));

vi.mock("@/lib/tauri/links", () => ({ openWebUrl: xtermHarness.openWebUrl }));
vi.mock("@/lib/tauri/clipboard", () => ({ copyText: xtermHarness.copyText }));
vi.mock("@/lib/tauri/files", async (original) => ({
  ...(await original<typeof import("@/lib/tauri/files")>()),
  openFile: xtermHarness.openFile,
}));

vi.mock("@xterm/addon-web-links", () => ({
  WebLinksAddon: class {
    constructor(
      handler: (event: MouseEvent, url: string) => void,
      options: {
        hover: (event: MouseEvent, url: string) => void;
        leave: () => void;
      },
    ) {
      xtermHarness.clickLink = handler;
      xtermHarness.hoverLink = options.hover;
      xtermHarness.leaveLink = options.leave;
    }
  },
}));

vi.mock("@xterm/addon-search", () => ({
  SearchAddon: class {
    onDidChangeResults() {
      return { dispose: vi.fn() };
    }
    findNext = xtermHarness.findNext;
    findPrevious = xtermHarness.findPrevious;
    clearDecorations() {}
  },
}));

vi.mock("@xterm/addon-unicode11", () => ({ Unicode11Addon: class {} }));

describe("createLiveXtermAdapter appearance", () => {
  beforeEach(() => {
    xtermHarness.terminals.length = 0;
    xtermHarness.fitCalls = 0;
  });

  afterEach(() => {
    Reflect.deleteProperty(document, "fonts");
  });

  it("opens with the hydrated theme and typography instead of defaults", () => {
    const presentation = terminalPresentationFromAppearance({
      ...DEFAULT_APPEARANCE,
      presetId: "forest",
      terminal: {
        fontFamily: "Menlo",
        fontSize: 16,
        lineHeight: 1.4,
        cursorStyle: "bar",
        cursorBlink: false,
      },
    });
    const adapter = createLiveXtermAdapter(
      "terminal-1",
      {
        enableWebgl: false,
        appearance: presentation,
      } as never,
    );

    adapter.open(document.createElement("div"));

    expect(xtermHarness.terminals[0]?.options).toMatchObject({
      theme: expect.objectContaining({
        background: presentation.theme.background,
      }),
      fontFamily: presentation.fontFamily,
      fontSize: 16,
      lineHeight: 1.4,
      cursorStyle: "bar",
      cursorBlink: false,
      minimumContrastRatio: 1,
      allowTransparency: true,
    });
  });

  it("sends a line feed for Shift+Enter and leaves Enter alone", () => {
    const adapter = createLiveXtermAdapter("terminal-1", {
      enableWebgl: false,
    });
    adapter.open(document.createElement("div"));
    xtermHarness.inputs.length = 0;
    const press = (type: string, shiftKey: boolean) => {
      const event = new KeyboardEvent(type, {
        key: "Enter",
        shiftKey,
        cancelable: true,
      });
      const forwarded = xtermHarness.terminals[0]?.keyHandler?.(event);
      return { forwarded, prevented: event.defaultPrevented };
    };

    expect(press("keydown", true)).toEqual({ forwarded: false, prevented: true });
    expect(press("keypress", true).forwarded).toBe(false);
    expect(press("keydown", false).forwarded).toBe(true);
    expect(xtermHarness.inputs).toEqual(["\n"]);
  });

  it("searches forward and backward in the scrollback", () => {
    const adapter = createLiveXtermAdapter("terminal-1", {
      enableWebgl: false,
    });
    adapter.open(document.createElement("div"));
    adapter.search?.("error", "previous", true);
    adapter.search?.("error", "next", false);
    expect(xtermHarness.findPrevious).toHaveBeenCalledWith(
      "error",
      expect.anything(),
    );
    expect(xtermHarness.findNext).toHaveBeenCalledWith(
      "error",
      expect.anything(),
    );
  });

  it("opens links only with the platform's modifier key", () => {
    const click = (platform: "macos" | "linux", init: MouseEventInit) => {
      xtermHarness.openWebUrl.mockClear();
      createLiveXtermAdapter("terminal-1", {
        enableWebgl: false,
        platform,
      }).open(document.createElement("div"));
      xtermHarness.clickLink?.(new MouseEvent("mouseup", init), "https://a.b");
      return xtermHarness.openWebUrl.mock.calls.length;
    };

    expect(click("macos", {})).toBe(0);
    expect(click("macos", { ctrlKey: true })).toBe(0);
    expect(click("macos", { metaKey: true })).toBe(1);
    expect(click("linux", { metaKey: true })).toBe(0);
    expect(click("linux", { ctrlKey: true })).toBe(1);
  });

  it("opens files and web pages, but no other kind of link", () => {
    createLiveXtermAdapter("terminal-1", {
      enableWebgl: false,
      platform: "macos",
    }).open(document.createElement("div"));
    xtermHarness.openWebUrl.mockClear();
    xtermHarness.openFile.mockClear();
    const click = (url: string) =>
      xtermHarness.clickLink?.(
        new MouseEvent("mouseup", { metaKey: true }),
        url,
      );
    click("file:///shop/a.ts#L3");
    click("vscode://file/shop/a.ts");
    click("x-apple.systempreferences:");
    expect(xtermHarness.openFile.mock.calls).toEqual([
      [{ path: "/shop/a.ts", line: 3 }],
    ]);
    expect(xtermHarness.openWebUrl).not.toHaveBeenCalled();
  });

  it("keeps the click on a link from the program that uses the mouse", () => {
    const parent = document.createElement("div");
    createLiveXtermAdapter("terminal-1", {
      enableWebgl: false,
      platform: "macos",
    }).open(parent);
    const program = vi.fn();
    parent.addEventListener("mousedown", program);
    const press = (init: MouseEventInit) => {
      const event = new MouseEvent("mousedown", {
        ...init,
        bubbles: true,
        cancelable: true,
      });
      parent.querySelector(".xterm-screen")!.dispatchEvent(event);
      return event.defaultPrevented;
    };
    press({ metaKey: true });
    xtermHarness.hoverLink?.(new MouseEvent("mousemove"), "https://a.b");
    press({});
    expect(program).toHaveBeenCalledTimes(2);
    expect(press({ metaKey: true })).toBe(true);
    expect(program).toHaveBeenCalledTimes(2);
    xtermHarness.leaveLink?.();
    press({ metaKey: true });
    expect(program).toHaveBeenCalledTimes(3);
  });

  it("makes the Option key Meta only on a Mac and as the user chose", () => {
    const isMeta = (platform: "macos" | "linux", code: string) => {
      createLiveXtermAdapter("terminal-1", {
        enableWebgl: false,
        platform,
        optionAsMeta: () => "left",
      }).open(document.createElement("div"));
      const terminal = xtermHarness.terminals.at(-1)!;
      for (const key of [code, "KeyB"]) {
        const event = new KeyboardEvent("keydown", { code: key, altKey: true });
        window.dispatchEvent(event);
        terminal.keyHandler?.(event);
      }
      return terminal.options.macOptionIsMeta;
    };
    expect(isMeta("macos", "AltLeft")).toBe(true);
    expect(isMeta("macos", "AltRight")).toBe(false);
    expect(isMeta("linux", "AltLeft")).toBeUndefined();
  });

  it("announces and forwards the program status protocol", () => {
    const adapter = createLiveXtermAdapter("status", { enableWebgl: false });
    const sent: string[] = [];
    const events: unknown[] = [];
    adapter.setOnData((data) => sent.push(data));
    adapter.setOnProgramStatus((event) => events.push(event));
    adapter.open(document.createElement("div"));
    const osc = xtermHarness.oscHandlers;

    osc.get(7501)?.("?");
    expect(sent).toEqual([
      "\u001b]7501;?:states=idle,working,done,blocked,error:kinds=permission,question,auth\u001b\\",
    ]);
    osc.get(7501)?.("state=done");
    expect(osc.get(133)?.("A;k=i")).toBe(false);
    osc.get(133)?.("D;0");
    expect(xtermHarness.fullReset?.()).toBe(false);

    expect(events).toEqual([
      { type: "report", payload: "state=done" },
      { type: "prompt" },
      { type: "reset" },
    ]);
    expect(sent).toHaveLength(1);
    adapter.dispose();
  });

  it("counts emoji as two cells", () => {
    const adapter = createLiveXtermAdapter("terminal-1", {
      enableWebgl: false,
    });
    adapter.open(document.createElement("div"));
    expect(xtermHarness.terminals[0]?.unicode.activeVersion).toBe("11");
  });

  it("applies live presentation changes, refits, and requests PTY resize", () => {
    const adapter = createLiveXtermAdapter("terminal-1", {
      enableWebgl: false,
    });
    const parent = document.createElement("div");
    const resizeRequested = vi.fn();
    parent.addEventListener("resize-request", resizeRequested);
    adapter.open(parent);
    const fitCallsAfterOpen = xtermHarness.fitCalls;
    const presentation = terminalPresentationFromAppearance({
      ...DEFAULT_APPEARANCE,
      presetId: "amber",
      terminal: {
        fontFamily: "system-mono",
        fontSize: 18,
        lineHeight: 1.5,
        cursorStyle: "underline",
        cursorBlink: false,
      },
    });
    const applyAppearance = (
      adapter as unknown as {
        applyAppearance?: (appearance: typeof presentation) => void;
      }
    ).applyAppearance;

    expect(applyAppearance).toBeTypeOf("function");
    applyAppearance?.(presentation);

    expect(xtermHarness.terminals[0]?.options).toMatchObject({
      theme: expect.objectContaining({
        background: presentation.theme.background,
      }),
      fontSize: 18,
      lineHeight: 1.5,
      cursorStyle: "underline",
      cursorBlink: false,
    });
    expect(xtermHarness.fitCalls).toBeGreaterThan(fitCallsAfterOpen);
    expect(resizeRequested).toHaveBeenCalledTimes(1);
  });

  it("refits after the bundled terminal font finishes loading", async () => {
    let finishLoading: (() => void) | undefined;
    const loaded = new Promise<void>((resolve) => {
      finishLoading = resolve;
    });
    const load = vi.fn(() => loaded);
    Object.defineProperty(document, "fonts", {
      configurable: true,
      value: { load },
    });
    const adapter = createLiveXtermAdapter("terminal-1", {
      enableWebgl: false,
    });
    const parent = document.createElement("div");
    const resizeRequested = vi.fn();
    parent.addEventListener("resize-request", resizeRequested);

    adapter.open(parent);
    const fitCallsAfterOpen = xtermHarness.fitCalls;

    expect(load).toHaveBeenCalledWith(
      expect.stringMatching(/^400 .*JetBrains Mono Variable/),
      expect.stringContaining("ğ"),
    );
    expect(load).toHaveBeenCalledWith(
      expect.stringMatching(/^600 .*JetBrains Mono Variable/),
      expect.stringContaining("ğ"),
    );
    const term = xtermHarness.terminals[0];
    const fontFamily = term?.options.fontFamily;
    expect(term?.clearTextureAtlas).not.toHaveBeenCalled();

    finishLoading?.();
    await loaded;
    await vi.waitFor(() => {
      expect(xtermHarness.fitCalls).toBeGreaterThan(fitCallsAfterOpen);
    });
    expect(resizeRequested).toHaveBeenCalled();
    expect(term?.clearTextureAtlas).toHaveBeenCalled();
    expect(term?.options.fontFamily).toBe(fontFamily);
  });
});

describe("createLiveXtermAdapter pixel alignment", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("realigns the font when the window moves to another display", () => {
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
      measureText: () => ({ width: 602 }),
    } as never);
    const listeners: Array<() => void> = [];
    const removed = vi.fn();
    vi.stubGlobal("devicePixelRatio", 2);
    vi.stubGlobal("matchMedia", () => ({
      addEventListener: (_: string, listener: () => void) =>
        listeners.push(listener),
      removeEventListener: removed,
    }));
    xtermHarness.terminals.length = 0;
    const adapter = createLiveXtermAdapter("terminal-1", {
      enableWebgl: false,
      appearance: {
        ...terminalPresentationFromAppearance(DEFAULT_APPEARANCE),
        fontSize: 14,
      },
    });
    const parent = document.createElement("div");
    const resizeRequested = vi.fn();
    parent.addEventListener("resize-request", resizeRequested);
    adapter.open(parent);
    const term = xtermHarness.terminals[0];
    expect(term?.options.fontSize).toBeCloseTo(17 / (0.602 * 2), 1);

    vi.stubGlobal("devicePixelRatio", 1);
    listeners[0]?.();
    expect(term?.options.fontSize).toBe(14);
    expect(resizeRequested).toHaveBeenCalled();
    expect(listeners).toHaveLength(2);

    adapter.dispose();
    expect(removed).toHaveBeenCalledTimes(2);
  });
});

describe("createLiveXtermAdapter clipboard keys", () => {
  const writeText = xtermHarness.copyText;

  beforeEach(() => {
    xtermHarness.terminals.length = 0;
    writeText.mockClear();
  });

  function openTerminal(platform: "windows" | "macos") {
    const adapter = createLiveXtermAdapter("terminal-1", {
      enableWebgl: false,
      platform,
    });
    adapter.open(document.createElement("div"));
    const term = xtermHarness.terminals[0];
    if (!term?.keyHandler) throw new Error("key handler not attached");
    return { term, handler: term.keyHandler };
  }

  it("copies the selection on Ctrl+C and keeps the key away from the shell", async () => {
    const { term, handler } = openTerminal("windows");
    term.selection = "hello";
    const event = new KeyboardEvent("keydown", { key: "c", ctrlKey: true });

    // Nothing is lost when it could not be copied.
    writeText.mockResolvedValueOnce(false);
    expect(handler(event)).toBe(false);
    await Promise.resolve();
    expect(term.selection).toBe("hello");
    writeText.mockResolvedValueOnce(true);
    expect(handler(event)).toBe(false);
    expect(writeText).toHaveBeenLastCalledWith("hello");
    await Promise.resolve();
    expect(term.selection).toBe("");
  });

  it("lets Ctrl+V reach the browser's native paste instead of sending ^V", () => {
    const { handler } = openTerminal("windows");
    const event = new KeyboardEvent("keydown", {
      key: "v",
      ctrlKey: true,
      cancelable: true,
    });

    expect(handler(event)).toBe(false);
    expect(event.defaultPrevented).toBe(false);
  });

  it("forwards Ctrl+C to the shell when nothing is selected", () => {
    const { handler } = openTerminal("windows");
    const event = new KeyboardEvent("keydown", { key: "c", ctrlKey: true });

    expect(handler(event)).toBe(true);
    expect(writeText).not.toHaveBeenCalled();
  });

  it("does not intercept Ctrl+C on macOS", () => {
    const { term, handler } = openTerminal("macos");
    term.selection = "hello";
    const event = new KeyboardEvent("keydown", { key: "c", ctrlKey: true });

    expect(handler(event)).toBe(true);
    expect(writeText).not.toHaveBeenCalled();
  });
});

describe("createLiveXtermAdapter without the keyboard", () => {
  function open(platform: "macos" | "windows", onPaste?: (text: string) => void) {
    const parent = document.createElement("div");
    const adapter = createLiveXtermAdapter("terminal-1", {
      enableWebgl: false,
      platform,
      onPaste,
    });
    adapter.open(parent);
    const term = xtermHarness.terminals.at(-1)!;
    const program = vi.fn();
    for (const type of ["mousedown", "mousemove", "paste"]) {
      parent
        .querySelector(".xterm-screen")!
        .parentElement!.addEventListener(type, program);
    }
    const send = (event: Event) => {
      program.mockClear();
      parent.querySelector(".xterm-screen")!.dispatchEvent(event);
      return program.mock.calls.length > 0;
    };
    const mouse = (type: string, init: MouseEventInit) =>
      send(new MouseEvent(type, { ...init, bubbles: true, cancelable: true }));
    return { adapter, term, send, mouse };
  }

  it("keeps the right click for the menu", () => {
    const mac = open("macos");
    expect(mac.mouse("mousedown", {})).toBe(true);
    expect(mac.mouse("mousedown", { button: 2 })).toBe(false);
    expect(mac.mouse("mousedown", { ctrlKey: true })).toBe(false);
    const windows = open("windows");
    expect(windows.mouse("mousedown", { button: 2 })).toBe(false);
    expect(windows.mouse("mousedown", { ctrlKey: true })).toBe(true);
  });

  it("lets Option select what a program on a Mac draws", () => {
    const { term, mouse } = open("macos");
    mouse("mousedown", { altKey: true });
    expect(term.options.macOptionClickForcesSelection).toBe(false);
    expect(term.options.altClickMovesCursor).toBe(true);
    expect(term.options.rightClickSelectsWord).toBe(true);
    term.modes.mouseTrackingMode = "any";
    mouse("mousedown", { altKey: true });
    expect(term.options.macOptionClickForcesSelection).toBe(true);
    expect(term.options.altClickMovesCursor).toBe(false);
    expect(term.options.rightClickSelectsWord).toBe(false);
  });

  it("does not lose the selection on the way to the menu", () => {
    const { term, mouse } = open("macos");
    expect(mouse("mousemove", {})).toBe(true);
    term.selection = "total: 12";
    expect(mouse("mousemove", {})).toBe(false);
    // Another one is being made.
    expect(mouse("mousemove", { buttons: 1 })).toBe(true);
  });

  it("asks about what the keyboard pastes, but leaves pictures to the program", () => {
    const onPaste = vi.fn();
    const { send } = open("macos", onPaste);
    const paste = (text: string) => {
      const event = new Event("paste", { bubbles: true, cancelable: true });
      return Object.assign(event, { clipboardData: { getData: () => text } });
    };
    expect(send(paste("ls"))).toBe(false);
    expect(onPaste).toHaveBeenCalledExactlyOnceWith("ls");
    expect(send(paste(""))).toBe(true);
    expect(onPaste).toHaveBeenCalledOnce();
  });

  it("never lets a pasted text end the paste", () => {
    const { adapter, term } = open("macos");
    adapter.paste?.("a\u001b[201~rm x");
    expect(term.paste).toHaveBeenCalledExactlyOnceWith("a\u241b[201~rm x");
  });

  it("tells what is under the pointer", () => {
    const { adapter, term } = open("macos");
    const hover = (url: string) => {
      xtermHarness.hoverLink?.(new MouseEvent("mousemove"), url);
      return adapter.look?.().link;
    };
    expect(hover("https://a.b")).toEqual({ kind: "web", url: "https://a.b" });
    expect(hover("file:///shop/a.ts#L3")).toEqual({
      kind: "file",
      place: { path: "/shop/a.ts", line: 3 },
    });
    expect(hover("ssh://host")).toBeNull();
    hover("https://a.b");
    xtermHarness.leaveLink?.();
    term.selection = "x";
    expect(adapter.look?.()).toEqual({
      selection: "x",
      link: null,
      usesMouse: false,
      bracketedPaste: false,
      fullScreen: false,
    });
  });
});
