import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { SearchAddon, type ISearchOptions } from "@xterm/addon-search";
import { WebLinksAddon } from "@xterm/addon-web-links";
import { Unicode11Addon } from "@xterm/addon-unicode11";
import type {
  TerminalAdapter,
  TerminalSearchDirection,
  TerminalSearchResults,
} from "@/features/terminal/runtime";
import {
  isProgramStatusQuery,
  PROGRAM_STATUS_REPLY,
  type ProgramStatusEvent,
} from "@/features/notifications/programStatus";
import { openWebUrl } from "@/lib/tauri/links";
import { createImageLayer, type ImageLayer } from "./images/imageLayer";
import { isSupportedOscNotification, parseOsc7Cwd } from "./osc";
import { resolveClipboardKeyAction } from "./clipboardKeys";
import { isNewLineKey, NEW_LINE_INPUT } from "./newLineKey";
import { measureLetterAdvance, pixelAlignedFontSize } from "./pixelAlignedFont";
import {
  detectDesktopPlatform,
  type DesktopPlatform,
} from "@/platform/detection";
import {
  DEFAULT_APPEARANCE,
  terminalPresentationFromAppearance,
  type TerminalPresentation,
} from "@/features/appearance/presets";

/** Covers both bundled font files; the browser loads each one on demand. */
const FONT_LOAD_SAMPLE = "Aağış";

/** The addon accepts #RRGGBB only. */
const SEARCH_DECORATIONS: ISearchOptions["decorations"] = {
  matchBackground: "#5c4a00",
  matchOverviewRuler: "#d9a400",
  activeMatchBackground: "#b36b00",
  activeMatchColorOverviewRuler: "#ff9d00",
};

export type XtermAdapterHooks = {
  onData?: (data: string) => void;
  onTitleChange?: (title: string) => void;
  onBell?: () => void;
  onCwdChange?: (cwd: string) => void;
  onAttention?: () => void;
};

export type LiveXtermHandle = TerminalAdapter & {
  getProposedSize: () => { cols: number; rows: number };
  setOnData: (handler: (data: string) => void) => void;
  setOnTitleChange: (handler: (title: string) => void) => void;
  setOnBell: (handler: () => void) => void;
  setOnCwdChange: (handler: (cwd: string) => void) => void;
  setOnAttention: (handler: () => void) => void;
  setOnProgramStatus: (handler: (event: ProgramStatusEvent) => void) => void;
  applyTheme: (theme: Record<string, string>) => void;
  applyAppearance: (appearance: TerminalPresentation) => void;
};

export function createLiveXtermAdapter(
  _sessionId: string,
  options: XtermAdapterHooks & {
    scrollback?: number;
    enableWebgl?: boolean;
    appearance?: TerminalPresentation;
    platform?: DesktopPlatform;
  } = {},
): LiveXtermHandle {
  const scrollback = options.scrollback ?? 10000;
  const platform = options.platform ?? detectDesktopPlatform();
  const wantWebgl = options.enableWebgl ?? import.meta.env.MODE !== "test";

  let term: Terminal | null = null;
  let fitAddon: FitAddon | null = null;
  let searchAddon: SearchAddon | null = null;
  let onSearchResults: ((results: TerminalSearchResults) => void) | null =
    null;
  let imageLayer: ImageLayer | null = null;
  let webglAddon: { dispose: () => void } | null = null;
  let webglWanted = false;
  let parentElement: HTMLElement | null = null;
  let disposed = false;
  let currentAppearance =
    options.appearance ??
    terminalPresentationFromAppearance(DEFAULT_APPEARANCE);
  let fontLoadSequence = 0;
  let stopWatchingPixelRatio: (() => void) | null = null;
  let onDataHandler: ((data: string) => void) | null = options.onData ?? null;
  let onTitleHandler: ((title: string) => void) | null =
    options.onTitleChange ?? null;
  let onBellHandler: (() => void) | null = options.onBell ?? null;
  let onCwdHandler: ((cwd: string) => void) | null =
    options.onCwdChange ?? null;
  let onAttentionHandler: (() => void) | null = options.onAttention ?? null;
  let onProgramStatusHandler: ((event: ProgramStatusEvent) => void) | null =
    null;
  const disposables: Array<{ dispose: () => void }> = [];

  // Links need the modifier, so plain clicks keep selecting text and reaching
  // apps that use the mouse.
  const linkHandler = {
    activate(event: MouseEvent, url: string) {
      if (platform === "macos" ? event.metaKey : event.ctrlKey) {
        openWebUrl(url);
      }
    },
    // An OSC 8 link can show any text, so reveal where it really goes.
    hover(_event: MouseEvent, url: string) {
      if (parentElement) parentElement.title = url;
    },
    leave() {
      parentElement?.removeAttribute("title");
    },
  };

  const alignedFontSize = (): number => {
    const { fontFamily, fontSize, fontWeight } = currentAppearance;
    return pixelAlignedFontSize(
      fontSize,
      measureLetterAdvance(document, fontFamily, fontWeight),
      window.devicePixelRatio,
    );
  };

  // The aligned size depends on the display the window is on.
  const watchPixelRatio = (): void => {
    stopWatchingPixelRatio?.();
    stopWatchingPixelRatio = null;
    if (typeof window.matchMedia !== "function") return;
    const query = window.matchMedia(
      `(resolution: ${window.devicePixelRatio}dppx)`,
    );
    const onChange = () => {
      watchPixelRatio();
      if (disposed || !term) return;
      term.options.fontSize = alignedFontSize();
      fitAddon?.fit();
      requestResize();
    };
    query.addEventListener?.("change", onChange);
    stopWatchingPixelRatio = () =>
      query.removeEventListener?.("change", onChange);
  };

  const ensure = (): Terminal => {
    if (disposed) {
      throw new Error("xterm adapter disposed");
    }
    if (!term) {
      term = new Terminal({
        scrollback,
        allowProposedApi: true,
        // Otherwise the softened edge of a glyph is painted as solid
        // background over its neighbour, leaving seams in progress bars.
        allowTransparency: true,
        linkHandler,
        ...currentAppearance,
        fontSize: alignedFontSize(),
      });
      imageLayer = createImageLayer(term);
      disposables.push(imageLayer);
      fitAddon = new FitAddon();
      term.loadAddon(fitAddon);
      term.loadAddon(new WebLinksAddon(linkHandler.activate, linkHandler));
      searchAddon = new SearchAddon();
      term.loadAddon(searchAddon);
      disposables.push(
        searchAddon.onDidChangeResults(({ resultIndex, resultCount }) => {
          onSearchResults?.({ index: resultIndex, count: resultCount });
        }),
      );
      // xterm defaults to Unicode 6, where emoji are one cell wide and overlap
      // the next character. Must be set before the first write.
      term.loadAddon(new Unicode11Addon());
      term.unicode.activeVersion = "11";

      const t = term;
      t.attachCustomKeyEventHandler((event) => {
        if (isNewLineKey(event) && !event.isComposing) {
          event.preventDefault();
          if (event.type === "keydown") t.input(NEW_LINE_INPUT);
          return false;
        }
        const action = resolveClipboardKeyAction(event, {
          platform,
          hasSelection: t.hasSelection(),
        });
        if (action === "copy") {
          event.preventDefault();
          void navigator.clipboard
            ?.writeText(t.getSelection())
            .catch(() => undefined);
          t.clearSelection();
          return false;
        }
        if (action === "ignore") {
          event.preventDefault();
          return false;
        }
        // "paste": skip xterm's ^V so the browser fires its native paste event,
        // which xterm turns into (bracketed) input.
        return action === "pass";
      });

      disposables.push(
        term.onData((data) => {
          onDataHandler?.(data);
        }),
      );
      disposables.push(
        term.onTitleChange((title) => {
          onTitleHandler?.(title);
        }),
      );
      disposables.push(
        term.onBell(() => {
          onBellHandler?.();
        }),
      );

      const oscDisposable = term.parser.registerOscHandler(7, (data) => {
        const cwd = parseOsc7Cwd(data);
        if (cwd) {
          onCwdHandler?.(cwd);
        }
        return true;
      });
      disposables.push(oscDisposable);
      disposables.push(
        term.parser.registerOscHandler(9, (data) => {
          if (isSupportedOscNotification(9, data)) {
            onAttentionHandler?.();
          }
          return true;
        }),
      );
      disposables.push(
        term.parser.registerOscHandler(777, (data) => {
          if (isSupportedOscNotification(777, data)) {
            onAttentionHandler?.();
          }
          return true;
        }),
        term.parser.registerOscHandler(7501, (data) => {
          if (isProgramStatusQuery(data)) onDataHandler?.(PROGRAM_STATUS_REPLY);
          else onProgramStatusHandler?.({ type: "report", payload: data });
          return true;
        }),
        // Shell prompt mark and full reset; false lets xterm handle them too.
        term.parser.registerOscHandler(133, (data) => {
          if (/^A(;|$)/.test(data)) onProgramStatusHandler?.({ type: "prompt" });
          return false;
        }),
        term.parser.registerEscHandler({ final: "c" }, () => {
          onProgramStatusHandler?.({ type: "reset" });
          return false;
        }),
      );
    }
    return term;
  };

  const requestResize = (): void => {
    parentElement?.dispatchEvent(
      new Event("resize-request", { bubbles: true }),
    );
  };

  const refitAfterFontLoad = (): void => {
    const fonts = parentElement?.ownerDocument.fonts;
    if (!fonts) return;
    const request = ++fontLoadSequence;
    const { fontFamily, fontSize, fontWeight, fontWeightBold } =
      currentAppearance;
    void Promise.all(
      [fontWeight, fontWeightBold].map((weight) =>
        fonts.load(`${weight} ${fontSize}px ${fontFamily}`, FONT_LOAD_SAMPLE),
      ),
    )
      .then(() => {
        if (disposed || request !== fontLoadSequence || !term) return;
        // Cells and cached glyphs may come from the fallback font. xterm only
        // re-measures when the option value changes.
        term.options.fontFamily = "monospace";
        term.options.fontFamily = fontFamily;
        term.options.fontSize = alignedFontSize();
        term.clearTextureAtlas();
        fitAddon?.fit();
        requestResize();
      })
      .catch(() => undefined);
  };

  const loadWebgl = async (): Promise<void> => {
    try {
      const { WebglAddon } = await import("@xterm/addon-webgl");
      // The terminal may have been closed or hidden in the meantime.
      if (!webglWanted || webglAddon || disposed || !term) return;
      const addon = new WebglAddon();
      addon.onContextLoss(() => {
        addon.dispose();
        if (webglAddon === addon) webglAddon = null;
      });
      term.loadAddon(addon);
      webglAddon = addon;
    } catch {
      // Without WebGL, xterm keeps drawing with the DOM.
      webglAddon = null;
    }
  };

  return {
    open(parent: HTMLElement) {
      parentElement = parent;
      const t = ensure();
      t.open(parent);
      fitAddon?.fit();
      refitAfterFontLoad();
      watchPixelRatio();
    },
    write(data: string, onParsed?: () => void) {
      const t = ensure();
      t.write(imageLayer?.take(data) ?? data, onParsed);
    },
    focus() {
      ensure().focus();
    },
    fit() {
      fitAddon?.fit();
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      stopWatchingPixelRatio?.();
      stopWatchingPixelRatio = null;
      for (const d of disposables) {
        try {
          d.dispose();
        } catch {
          // noop
        }
      }
      disposables.length = 0;
      try {
        webglAddon?.dispose();
      } catch {
        // noop
      }
      webglAddon = null;
      try {
        term?.dispose();
      } catch {
        // noop
      }
      term = null;
      imageLayer = null;
      fitAddon = null;
      searchAddon = null;
      onSearchResults = null;
      parentElement = null;
    },
    attachWebgl() {
      webglWanted = wantWebgl;
      if (webglWanted) void loadWebgl();
      return webglWanted;
    },
    detachWebgl() {
      webglWanted = false;
      try {
        webglAddon?.dispose();
      } catch {
        // noop
      }
      webglAddon = null;
    },
    paste(text: string) {
      ensure().paste(text);
    },
    search(
      searchTerm: string,
      direction: TerminalSearchDirection,
      fromLatest: boolean,
    ) {
      if (fromLatest) term?.clearSelection();
      const options = { decorations: SEARCH_DECORATIONS };
      if (direction === "next") searchAddon?.findNext(searchTerm, options);
      else searchAddon?.findPrevious(searchTerm, options);
    },
    clearSearch() {
      searchAddon?.clearDecorations();
      term?.clearSelection();
    },
    setOnSearchResults(handler: (results: TerminalSearchResults) => void) {
      onSearchResults = handler;
    },
    getProposedSize() {
      if (!term) return { cols: 80, rows: 24 };
      return { cols: term.cols, rows: term.rows };
    },
    setOnData(handler: (data: string) => void) {
      onDataHandler = handler;
    },
    setOnTitleChange(handler: (title: string) => void) {
      onTitleHandler = handler;
    },
    setOnBell(handler: () => void) {
      onBellHandler = handler;
    },
    setOnCwdChange(handler: (cwd: string) => void) {
      onCwdHandler = handler;
    },
    setOnAttention(handler: () => void) {
      onAttentionHandler = handler;
    },
    setOnProgramStatus(handler: (event: ProgramStatusEvent) => void) {
      onProgramStatusHandler = handler;
    },
    applyTheme(theme: Record<string, string>) {
      if (disposed || !term) return;
      term.options.theme = theme;
    },
    applyAppearance(appearance: TerminalPresentation) {
      if (disposed) return;
      currentAppearance = appearance;
      if (!term) return;
      term.options = { ...appearance, fontSize: alignedFontSize() };
      fitAddon?.fit();
      requestResize();
      refitAfterFontLoad();
    },
  };
}
