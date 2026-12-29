import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { SearchAddon, type ISearchOptions } from "@xterm/addon-search";
import { WebLinksAddon } from "@xterm/addon-web-links";
import { Unicode11Addon } from "@xterm/addon-unicode11";
import type {
  LinkTarget,
  TerminalAdapter,
  TerminalSearchDirection,
  TerminalSearchResults,
} from "@/features/terminal/runtime";
import {
  isProgramStatusQuery,
  PROGRAM_STATUS_REPLY,
  type ProgramStatusEvent,
} from "@/features/notifications/programStatus";
import { copyText } from "@/lib/tauri/clipboard";
import { findFiles, openFile } from "@/lib/tauri/files";
import { openWebUrl } from "@/lib/tauri/links";
import { createCommandMarks, type CommandMarks } from "./commandMarks";
import {
  collectKeys,
  countWords,
  findText,
  revealText,
  type TextMatch,
} from "./findText";
import { createImageLayer, type ImageLayer } from "./images/imageLayer";
import { createFileLinks, parseFileUrl } from "./links/fileLinks";
import { isOptionMeta, type OptionAsMeta } from "./optionKey";
import { isSupportedOscNotification, parseOsc7Cwd } from "./osc";
import { resolveClipboardKeyAction } from "./clipboardKeys";
import { isNewLineKey, NEW_LINE_INPUT } from "./newLineKey";
import { measureLetterAdvance, pixelAlignedFontSize } from "./pixelAlignedFont";
import { readScreen } from "./screen";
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
  /** The user pastes with the keyboard; without it the text just goes in. */
  onPaste?: (text: string) => void;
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
  sessionId: string,
  options: XtermAdapterHooks & {
    scrollback?: number;
    enableWebgl?: boolean;
    appearance?: TerminalPresentation;
    platform?: DesktopPlatform;
    optionAsMeta?: () => OptionAsMeta;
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
  let commandMarks: CommandMarks | null = null;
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
  const opensLinks = (event: MouseEvent) =>
    event.button === 0 &&
    (platform === "macos" ? event.metaKey : event.ctrlKey);
  let link: LinkTarget | null = null;
  const targetOf = (url: string): LinkTarget | null => {
    const place = parseFileUrl(url);
    if (place) return { kind: "file", place };
    return /^https?:/i.test(url) ? { kind: "web", url } : null;
  };
  const hoverLink = (target: LinkTarget | null, title: string) => {
    link = target;
    if (parentElement) parentElement.title = title;
  };
  const linkHandler = {
    // Programs link to files too; anything else than those is ignored.
    allowNonHttpProtocols: true,
    activate(event: MouseEvent, url: string) {
      if (!opensLinks(event)) return;
      const target = targetOf(url);
      if (target?.kind === "file") openFile(target.place);
      else if (target) openWebUrl(target.url);
    },
    // An OSC 8 link can show any text, so reveal where it really goes.
    hover(_event: MouseEvent, url: string) {
      hoverLink(targetOf(url), url);
    },
    leave() {
      link = null;
      parentElement?.removeAttribute("title");
    },
  };

  // A program that uses the mouse would take it for a click on what it shows.
  // xterm's own listener for links comes first and still gets it.
  const keepClick = (event: MouseEvent) => {
    if (!term) return;
    const isMac = platform === "macos";
    // The menu opens for it. Claude Code would paste as well, and any program
    // that gets it takes the selection away.
    const opensMenu =
      event.button === 2 || (isMac && event.button === 0 && event.ctrlKey);
    // xterm reads these right after this, for the same click.
    const isPlain = term.modes.mouseTrackingMode === "none";
    // It moves the cursor there with arrow keys, which only a shell expects.
    term.options.altClickMovesCursor = isPlain;
    if (isMac) {
      // What a program draws can be selected with Option, as with Shift
      // elsewhere; without a program that key selects a block. The word under
      // the pointer is only in a plain shell what the user means.
      term.options.macOptionClickForcesSelection = !isPlain;
      term.options.rightClickSelectsWord = isPlain;
    }
    if (!opensMenu && !(link && opensLinks(event))) return;
    event.preventDefault();
    event.stopPropagation();
  };

  // A program that follows the pointer would get each step of it as input, and
  // input ends the selection before anybody can copy it.
  const keepSelection = (event: MouseEvent) => {
    if (event.buttons === 0 && term?.hasSelection()) event.stopPropagation();
  };

  const pasteWithKeys = (event: ClipboardEvent) => {
    const text = event.clipboardData?.getData("text/plain");
    // Without text it may be a picture, and xterm says that something was
    // pasted; Claude Code looks for the picture then.
    if (!text || !options.onPaste) return;
    event.preventDefault();
    event.stopPropagation();
    options.onPaste(text);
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
      commandMarks = createCommandMarks(t);
      disposables.push(
        commandMarks,
        t.registerLinkProvider(
          createFileLinks(t, {
            find: (paths) => findFiles(sessionId, paths),
            activate: (event, place) => {
              if (opensLinks(event)) openFile(place);
            },
            hover: (_event, place) =>
              hoverLink({ kind: "file", place }, place.path),
            leave: linkHandler.leave,
          }),
        ),
      );
      t.attachCustomKeyEventHandler((event) => {
        // xterm reads it right after this, for the same key.
        if (platform === "macos" && options.optionAsMeta) {
          t.options.macOptionIsMeta = isOptionMeta(options.optionAsMeta());
        }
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
          const copied = t.getSelection();
          void copyText(copied).then((isDone) => {
            if (isDone && t.getSelection() === copied) t.clearSelection();
          });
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
      const screen = t.element?.querySelector<HTMLElement>(".xterm-screen");
      screen?.addEventListener("mousedown", keepClick);
      screen?.addEventListener("mousemove", keepSelection);
      parent.addEventListener("paste", pasteWithKeys, true);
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
      commandMarks = null;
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
      // Otherwise a text could say that the paste ends in the middle of it, and
      // a shell would run the rest.
      ensure().paste(text.replaceAll("\u001b", "\u241b"));
    },
    input(data: string) {
      ensure().input(data);
    },
    look() {
      const { modes, buffer } = ensure();
      return {
        selection: ensure().getSelection(),
        link,
        usesMouse: modes.mouseTrackingMode !== "none",
        bracketedPaste: modes.bracketedPasteMode,
        fullScreen: buffer.active.type === "alternate",
      };
    },
    screen() {
      return readScreen(ensure());
    },
    selectAll() {
      ensure().selectAll();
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
    goToCommand(direction: TerminalSearchDirection) {
      return commandMarks?.goTo(direction) ?? true;
    },
    findText(text: string, limit: number) {
      return findText(ensure(), text, limit);
    },
    countWords(words: string[]) {
      return countWords(ensure(), words);
    },
    collectKeys(codes: readonly string[]) {
      return collectKeys(ensure(), codes);
    },
    reveal(match: TextMatch) {
      if (term) revealText(term, match);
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
