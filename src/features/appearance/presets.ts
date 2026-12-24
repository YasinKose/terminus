import {
  BUNDLED_TERMINAL_FONT,
  parseTerminalFontFamily,
  terminalFontStack,
} from "./terminalFonts";

export type PresetId =
  | "ocean"
  | "orchid"
  | "forest"
  | "rose"
  | "amber"
  | "graphite"
  | "paper";

export type AppColorTokens = {
  background: string;
  foreground: string;
  card: string;
  cardForeground: string;
  primary: string;
  primaryForeground: string;
  muted: string;
  mutedForeground: string;
  accent: string;
  accentForeground: string;
  destructive: string;
  border: string;
  ring: string;
};

export type AnsiPalette = {
  black: string;
  red: string;
  green: string;
  yellow: string;
  blue: string;
  magenta: string;
  cyan: string;
  white: string;
  brightBlack: string;
  brightRed: string;
  brightGreen: string;
  brightYellow: string;
  brightBlue: string;
  brightMagenta: string;
  brightCyan: string;
  brightWhite: string;
};

export type XtermThemeTokens = {
  background: string;
  foreground: string;
  cursor: string;
  cursorAccent: string;
  selectionBackground: string;
  selectionForeground: string;
} & AnsiPalette;

export type AppearancePreset = {
  id: PresetId;
  label: string;
  scheme: "dark" | "light";
  app: AppColorTokens;
  xterm: XtermThemeTokens;
};

export type TerminalCursorStyle = "block" | "bar" | "underline";

export type TerminalAppearanceSettings = {
  /** Built-in font id or installed family name. */
  fontFamily: string;
  fontSize: number;
  lineHeight: number;
  cursorStyle: TerminalCursorStyle;
  cursorBlink: boolean;
};

export const TERMINAL_CURSOR_STYLES = [
  "block",
  "bar",
  "underline",
] as const satisfies ReadonlyArray<TerminalCursorStyle>;

export type AppearanceSettings = {
  presetId: PresetId;
  paneBorderWidth: number;
  paneRadius: number;
  activePaneHighlight: boolean;
  terminal: TerminalAppearanceSettings;
};

export type TerminalPresentation = {
  theme: XtermThemeTokens;
  fontFamily: string;
  fontSize: number;
  lineHeight: number;
  fontWeight: number;
  fontWeightBold: number;
  cursorStyle: TerminalCursorStyle;
  cursorInactiveStyle: "outline";
  cursorBlink: boolean;
  customGlyphs: boolean;
  minimumContrastRatio: number;
};

export const APP_TOKEN_KEYS = [
  "background",
  "foreground",
  "card",
  "cardForeground",
  "primary",
  "primaryForeground",
  "muted",
  "mutedForeground",
  "accent",
  "accentForeground",
  "destructive",
  "border",
  "ring",
] as const satisfies ReadonlyArray<keyof AppColorTokens>;

export const ANSI_KEYS = [
  "black",
  "red",
  "green",
  "yellow",
  "blue",
  "magenta",
  "cyan",
  "white",
  "brightBlack",
  "brightRed",
  "brightGreen",
  "brightYellow",
  "brightBlue",
  "brightMagenta",
  "brightCyan",
  "brightWhite",
] as const satisfies ReadonlyArray<keyof AnsiPalette>;

export const XTERM_THEME_KEYS = [
  "background",
  "foreground",
  "cursor",
  "cursorAccent",
  "selectionBackground",
  "selectionForeground",
  ...ANSI_KEYS,
] as const;

export const DEFAULT_TERMINAL_APPEARANCE: TerminalAppearanceSettings = {
  fontFamily: BUNDLED_TERMINAL_FONT,
  fontSize: 14,
  lineHeight: 1.1,
  cursorStyle: "block",
  cursorBlink: true,
};

export const DEFAULT_APPEARANCE: AppearanceSettings = {
  presetId: "ocean",
  paneBorderWidth: 1,
  paneRadius: 8,
  activePaneHighlight: true,
  terminal: { ...DEFAULT_TERMINAL_APPEARANCE },
};

function hex(h: string): string {
  return h;
}

/**
 * Many of the terminal colours come from Night Owl, Dracula, Radix Colors,
 * moonfly, Ayu and Primer (all MIT). The tests hold what every palette must keep.
 */
export const PRESETS: Record<PresetId, AppearancePreset> = {
  ocean: {
    id: "ocean",
    label: "Ocean",
    scheme: "dark",
    app: {
      background: hex("#061629"),
      foreground: hex("#d6deeb"),
      card: hex("#0d1f35"),
      cardForeground: hex("#d6deeb"),
      primary: hex("#38bdf8"),
      primaryForeground: hex("#061629"),
      muted: hex("#152941"),
      mutedForeground: hex("#9aabbf"),
      accent: hex("#1d324d"),
      accentForeground: hex("#d6deeb"),
      destructive: hex("#ff7b72"),
      border: hex("#2c4361"),
      ring: hex("#38bdf8"),
    },
    xterm: {
      background: hex("#061629"),
      foreground: hex("#d6deeb"),
      cursor: hex("#38bdf8"),
      cursorAccent: hex("#061629"),
      selectionBackground: hex("#38bdf840"),
      selectionForeground: hex("#d6deeb"),
      black: hex("#0d1f35"),
      red: hex("#ef5350"),
      green: hex("#22da6e"),
      yellow: hex("#ffca16"),
      blue: hex("#82aaff"),
      magenta: hex("#c792ea"),
      cyan: hex("#4ccce6"),
      white: hex("#b3c0ca"),
      brightBlack: hex("#748294"),
      brightRed: hex("#ff6f6b"),
      brightGreen: hex("#5fee94"),
      brightYellow: hex("#ffdf7c"),
      brightBlue: hex("#9dbdff"),
      brightMagenta: hex("#eea4ff"),
      brightCyan: hex("#6eddf5"),
      brightWhite: hex("#edf3f7"),
    },
  },
  orchid: {
    id: "orchid",
    label: "Orchid",
    scheme: "dark",
    app: {
      background: hex("#1b1227"),
      foreground: hex("#eeeef0"),
      card: hex("#251a32"),
      cardForeground: hex("#eeeef0"),
      primary: hex("#c084fc"),
      primaryForeground: hex("#1b1227"),
      muted: hex("#2f223f"),
      mutedForeground: hex("#b2a7c1"),
      accent: hex("#3a2b4c"),
      accentForeground: hex("#eeeef0"),
      destructive: hex("#ff6e6e"),
      border: hex("#48385d"),
      ring: hex("#c084fc"),
    },
    xterm: {
      background: hex("#1b1227"),
      foreground: hex("#eeeef0"),
      cursor: hex("#c084fc"),
      cursorAccent: hex("#1b1227"),
      selectionBackground: hex("#c084fc47"),
      selectionForeground: hex("#eeeef0"),
      black: hex("#251a32"),
      red: hex("#ff6e6e"),
      green: hex("#5ce483"),
      yellow: hex("#ecde72"),
      blue: hex("#77a4f6"),
      magenta: hex("#ff79c6"),
      cyan: hex("#75dcf0"),
      white: hex("#c1baca"),
      brightBlack: hex("#847c90"),
      brightRed: hex("#ff8a85"),
      brightGreen: hex("#7cf49a"),
      brightYellow: hex("#fdf08e"),
      brightBlue: hex("#8eb6ff"),
      brightMagenta: hex("#ffa1dc"),
      brightCyan: hex("#92edff"),
      brightWhite: hex("#f3f0f7"),
    },
  },
  forest: {
    id: "forest",
    label: "Forest",
    scheme: "dark",
    app: {
      background: hex("#091a11"),
      foreground: hex("#e2eae5"),
      card: hex("#0f2418"),
      cardForeground: hex("#e2eae5"),
      primary: hex("#4ade80"),
      primaryForeground: hex("#091a11"),
      muted: hex("#162e21"),
      mutedForeground: hex("#9aafa2"),
      accent: hex("#1c3929"),
      accentForeground: hex("#e2eae5"),
      destructive: hex("#ff7b76"),
      border: hex("#294836"),
      ring: hex("#4ade80"),
    },
    xterm: {
      background: hex("#091a11"),
      foreground: hex("#e2eae5"),
      cursor: hex("#4ade80"),
      cursorAccent: hex("#091a11"),
      selectionBackground: hex("#4ade8047"),
      selectionForeground: hex("#e2eae5"),
      black: hex("#0f2418"),
      red: hex("#ff7b76"),
      green: hex("#3dd68c"),
      yellow: hex("#ffca16"),
      blue: hex("#70b8ff"),
      magenta: hex("#e796f3"),
      cyan: hex("#65d9df"),
      white: hex("#b6c1ba"),
      brightBlack: hex("#76847b"),
      brightRed: hex("#ffa09a"),
      brightGreen: hex("#64e6a1"),
      brightYellow: hex("#ffdf7c"),
      brightBlue: hex("#95c9ff"),
      brightMagenta: hex("#f4acff"),
      brightCyan: hex("#83eaef"),
      brightWhite: hex("#eff3f0"),
    },
  },
  rose: {
    id: "rose",
    label: "Rose",
    scheme: "dark",
    app: {
      background: hex("#1f0f1a"),
      foreground: hex("#eeeef0"),
      card: hex("#2a1724"),
      cardForeground: hex("#eeeef0"),
      primary: hex("#ff71ab"),
      primaryForeground: hex("#1f0f1a"),
      muted: hex("#37202f"),
      mutedForeground: hex("#c0a7b6"),
      accent: hex("#432a3b"),
      accentForeground: hex("#eeeef0"),
      destructive: hex("#ff6d59"),
      border: hex("#58384e"),
      ring: hex("#ff71ab"),
    },
    xterm: {
      background: hex("#1f0f1a"),
      foreground: hex("#eeeef0"),
      cursor: hex("#ff71ab"),
      cursorAccent: hex("#1f0f1a"),
      selectionBackground: hex("#ff71ab42"),
      selectionForeground: hex("#eeeef0"),
      black: hex("#2a1724"),
      red: hex("#ff6557"),
      green: hex("#8cc85f"),
      yellow: hex("#f2cd6f"),
      blue: hex("#80a0ff"),
      magenta: hex("#cf87e8"),
      cyan: hex("#79dac8"),
      white: hex("#c6b9c1"),
      brightBlack: hex("#927e8a"),
      brightRed: hex("#fe897b"),
      brightGreen: hex("#a1d979"),
      brightYellow: hex("#fde18b"),
      brightBlue: hex("#99b4ff"),
      brightMagenta: hex("#de9cf6"),
      brightCyan: hex("#93ebda"),
      brightWhite: hex("#f6f0f3"),
    },
  },
  amber: {
    id: "amber",
    label: "Amber",
    scheme: "dark",
    app: {
      background: hex("#242d3d"),
      foreground: hex("#e5e9f0"),
      card: hex("#2c3749"),
      cardForeground: hex("#e5e9f0"),
      primary: hex("#ffcc66"),
      primaryForeground: hex("#1a222e"),
      muted: hex("#354155"),
      mutedForeground: hex("#b5bece"),
      accent: hex("#3f4b62"),
      accentForeground: hex("#e5e9f0"),
      destructive: hex("#ff8d87"),
      border: hex("#48566e"),
      ring: hex("#ffcc66"),
    },
    xterm: {
      background: hex("#242d3d"),
      foreground: hex("#e5e9f0"),
      cursor: hex("#ffcc66"),
      cursorAccent: hex("#242d3d"),
      selectionBackground: hex("#8fb4ea38"),
      selectionForeground: hex("#e5e9f0"),
      black: hex("#2c3749"),
      red: hex("#fc7d7a"),
      green: hex("#87d96c"),
      yellow: hex("#ffcc66"),
      blue: hex("#73b8ff"),
      magenta: hex("#d0a0f3"),
      cyan: hex("#95e6cb"),
      white: hex("#c4cbd7"),
      brightBlack: hex("#8f99a8"),
      brightRed: hex("#ffa59f"),
      brightGreen: hex("#9eea86"),
      brightYellow: hex("#ffe79c"),
      brightBlue: hex("#97c9ff"),
      brightMagenta: hex("#dfb5fe"),
      brightCyan: hex("#adf7dd"),
      brightWhite: hex("#f4f7fc"),
    },
  },
  graphite: {
    id: "graphite",
    label: "Graphite",
    scheme: "dark",
    app: {
      background: hex("#232323"),
      foreground: hex("#eeeeee"),
      card: hex("#2c2c2c"),
      cardForeground: hex("#eeeeee"),
      primary: hex("#e0e0e0"),
      primaryForeground: hex("#1c1c1c"),
      muted: hex("#353535"),
      mutedForeground: hex("#b8b8b8"),
      accent: hex("#3f3f3f"),
      accentForeground: hex("#eeeeee"),
      destructive: hex("#ff7b72"),
      border: hex("#464646"),
      ring: hex("#e0e0e0"),
    },
    xterm: {
      background: hex("#232323"),
      foreground: hex("#eeeeee"),
      cursor: hex("#e0e0e0"),
      cursorAccent: hex("#232323"),
      selectionBackground: hex("#ffffff2e"),
      selectionForeground: hex("#eeeeee"),
      black: hex("#2c2c2c"),
      red: hex("#ff7b72"),
      green: hex("#56d364"),
      yellow: hex("#e3b341"),
      blue: hex("#58a6ff"),
      magenta: hex("#be8fff"),
      cyan: hex("#49d1d8"),
      white: hex("#cccccc"),
      brightBlack: hex("#8e8e8e"),
      brightRed: hex("#ffa198"),
      brightGreen: hex("#79e784"),
      brightYellow: hex("#fbd26b"),
      brightBlue: hex("#79c0ff"),
      brightMagenta: hex("#d2a8ff"),
      brightCyan: hex("#7de9e8"),
      brightWhite: hex("#ffffff"),
    },
  },
  paper: {
    id: "paper",
    label: "Paper",
    scheme: "light",
    app: {
      background: hex("#fafbfd"),
      foreground: hex("#1f2328"),
      card: hex("#eff2f6"),
      cardForeground: hex("#1f2328"),
      primary: hex("#24303f"),
      primaryForeground: hex("#ffffff"),
      muted: hex("#e5e9ee"),
      mutedForeground: hex("#545d68"),
      accent: hex("#dbe0e7"),
      accentForeground: hex("#1f2328"),
      destructive: hex("#cf222e"),
      border: hex("#cad1d9"),
      ring: hex("#24303f"),
    },
    xterm: {
      background: hex("#fafbfd"),
      foreground: hex("#1f2328"),
      cursor: hex("#24303f"),
      cursorAccent: hex("#fafbfd"),
      selectionBackground: hex("#5b8def4d"),
      selectionForeground: hex("#1f2328"),
      black: hex("#1f2328"),
      red: hex("#cf222e"),
      green: hex("#1a7f37"),
      yellow: hex("#8e6506"),
      blue: hex("#0969da"),
      magenta: hex("#9937b4"),
      cyan: hex("#037a84"),
      white: hex("#59636e"),
      brightBlack: hex("#656c76"),
      brightRed: hex("#a40e26"),
      brightGreen: hex("#116329"),
      brightYellow: hex("#755000"),
      brightBlue: hex("#014da9"),
      brightMagenta: hex("#792291"),
      brightCyan: hex("#036169"),
      brightWhite: hex("#393f46"),
    },
  },
};

export const PRESET_ORDER: PresetId[] = [
  "ocean",
  "orchid",
  "forest",
  "rose",
  "amber",
  "graphite",
  "paper",
];

export function getPreset(id: PresetId): AppearancePreset {
  return PRESETS[id];
}

export function isPresetId(value: unknown): value is PresetId {
  return (
    typeof value === "string" &&
    (PRESET_ORDER as string[]).includes(value)
  );
}

export function parseAppearanceSettings(
  raw: unknown,
): AppearanceSettings | null {
  if (!raw || typeof raw !== "object") return null;
  const o = raw as Record<string, unknown>;
  // One that is gone, or of a newer version: the other settings still count.
  const presetId = isPresetId(o.presetId)
    ? o.presetId
    : DEFAULT_APPEARANCE.presetId;
  const paneBorderWidth =
    typeof o.paneBorderWidth === "number" && Number.isFinite(o.paneBorderWidth)
      ? clamp(o.paneBorderWidth, 0, 8)
      : DEFAULT_APPEARANCE.paneBorderWidth;
  const paneRadius =
    typeof o.paneRadius === "number" && Number.isFinite(o.paneRadius)
      ? clamp(o.paneRadius, 0, 24)
      : DEFAULT_APPEARANCE.paneRadius;
  const activePaneHighlight =
    typeof o.activePaneHighlight === "boolean"
      ? o.activePaneHighlight
      : DEFAULT_APPEARANCE.activePaneHighlight;
  const terminal = parseTerminalAppearanceSettings(o.terminal);
  return {
    presetId,
    paneBorderWidth,
    paneRadius,
    activePaneHighlight,
    terminal,
  };
}

function clamp(n: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, n));
}

function parseTerminalAppearanceSettings(
  raw: unknown,
): TerminalAppearanceSettings {
  if (!raw || typeof raw !== "object") {
    return { ...DEFAULT_TERMINAL_APPEARANCE };
  }
  const terminal = raw as Record<string, unknown>;
  const fontFamily =
    parseTerminalFontFamily(terminal.fontFamily) ??
    DEFAULT_TERMINAL_APPEARANCE.fontFamily;
  const fontSize =
    typeof terminal.fontSize === "number" && Number.isFinite(terminal.fontSize)
      ? Math.round(clamp(terminal.fontSize, 12, 20))
      : DEFAULT_TERMINAL_APPEARANCE.fontSize;
  const lineHeight =
    typeof terminal.lineHeight === "number" &&
    Number.isFinite(terminal.lineHeight)
      ? clamp(terminal.lineHeight, 1, 1.6)
      : DEFAULT_TERMINAL_APPEARANCE.lineHeight;
  const cursorStyle = (TERMINAL_CURSOR_STYLES as readonly unknown[]).includes(
    terminal.cursorStyle,
  )
    ? (terminal.cursorStyle as TerminalCursorStyle)
    : DEFAULT_TERMINAL_APPEARANCE.cursorStyle;
  const cursorBlink =
    typeof terminal.cursorBlink === "boolean"
      ? terminal.cursorBlink
      : DEFAULT_TERMINAL_APPEARANCE.cursorBlink;
  return { fontFamily, fontSize, lineHeight, cursorStyle, cursorBlink };
}

export function relativeLuminance(color: string): number {
  const rgb = parseHexRgb(color);
  if (!rgb) return 0;
  const [r, g, b] = rgb.map((c) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function contrastRatio(a: string, b: string): number {
  const l1 = relativeLuminance(a);
  const l2 = relativeLuminance(b);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

function parseHexRgb(color: string): [number, number, number] | null {
  const m = color
    .trim()
    .replace(/^#/, "")
    .match(/^([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i);
  if (!m) return null;
  let h = m[1];
  if (h.length === 3) {
    h = h
      .split("")
      .map((c) => c + c)
      .join("");
  }
  if (h.length === 8) {
    h = h.slice(0, 6);
  }
  return [
    parseInt(h.slice(0, 2), 16),
    parseInt(h.slice(2, 4), 16),
    parseInt(h.slice(4, 6), 16),
  ];
}

export function applyAppearanceToDocument(
  settings: AppearanceSettings,
  doc: Document = document,
): void {
  const root = doc.documentElement;
  const preset = getPreset(settings.presetId);
  root.setAttribute("data-scheme", preset.scheme);
  const app = preset.app;
  for (const key of APP_TOKEN_KEYS) {
    const cssKey =
      key === "cardForeground"
        ? "--card-foreground"
        : key === "primaryForeground"
          ? "--primary-foreground"
          : key === "mutedForeground"
            ? "--muted-foreground"
            : key === "accentForeground"
              ? "--accent-foreground"
              : `--${key.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`)}`;
    root.style.setProperty(cssKey, app[key]);
  }
  root.style.setProperty("--background", app.background);
  root.style.setProperty("--foreground", app.foreground);
  root.style.setProperty("--card", app.card);
  root.style.setProperty("--card-foreground", app.cardForeground);
  root.style.setProperty("--primary", app.primary);
  root.style.setProperty("--primary-foreground", app.primaryForeground);
  root.style.setProperty("--muted", app.muted);
  root.style.setProperty("--muted-foreground", app.mutedForeground);
  root.style.setProperty("--accent", app.accent);
  root.style.setProperty("--accent-foreground", app.accentForeground);
  root.style.setProperty("--destructive", app.destructive);
  root.style.setProperty("--border", app.border);
  root.style.setProperty("--ring", app.ring);
  const terminalTheme = preset.xterm;
  root.style.setProperty("--terminal-background", terminalTheme.background);
  root.style.setProperty("--terminal-foreground", terminalTheme.foreground);
  root.style.setProperty("--terminal-cursor", terminalTheme.cursor);
  root.style.setProperty(
    "--terminal-selection-background",
    terminalTheme.selectionBackground,
  );
  for (const key of ANSI_KEYS) {
    root.style.setProperty(
      `--terminal-${key.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`)}`,
      terminalTheme[key],
    );
  }
  root.style.setProperty(
    "--terminal-font-family",
    terminalFontStack(settings.terminal.fontFamily),
  );
  root.style.setProperty(
    "--terminal-font-size",
    `${settings.terminal.fontSize}px`,
  );
  root.style.setProperty(
    "--terminal-line-height",
    String(settings.terminal.lineHeight),
  );
  root.style.setProperty("--pane-border-width", `${settings.paneBorderWidth}px`);
  root.style.setProperty("--pane-radius", `${settings.paneRadius}px`);
  root.style.setProperty("--radius", `${Math.max(settings.paneRadius, 4)}px`);
  root.setAttribute(
    "data-active-pane-highlight",
    settings.activePaneHighlight ? "on" : "off",
  );
}

export function xtermThemeFromPreset(id: PresetId): XtermThemeTokens {
  return { ...getPreset(id).xterm };
}

export function terminalPresentationFromAppearance(
  appearance: AppearanceSettings,
): TerminalPresentation {
  const { scheme } = getPreset(appearance.presetId);
  return {
    theme: xtermThemeFromPreset(appearance.presetId),
    fontFamily: terminalFontStack(appearance.terminal.fontFamily),
    fontSize: appearance.terminal.fontSize,
    lineHeight: appearance.terminal.lineHeight,
    fontWeight: 400,
    fontWeightBold: 600,
    cursorStyle: appearance.terminal.cursorStyle,
    cursorInactiveStyle: "outline",
    cursorBlink: appearance.terminal.cursorBlink,
    customGlyphs: true,
    // Show the colors programs ask for. Most assume a dark terminal, so the
    // light themes still need help to keep their text readable.
    minimumContrastRatio: scheme === "light" ? 4.5 : 1,
  };
}
