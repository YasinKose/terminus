import type { ProgramStatusEvent } from "@/features/notifications/programStatus";
import type { TerminalPresentation } from "@/features/appearance/presets";
import type { TextFindings, TextMatch } from "../findText";
import type { FilePlace } from "../links/fileLinks";
import type { ScreenLine } from "../screen";

export type TerminalSearchDirection = "next" | "previous";
/** `index` is -1 when there are more matches than the terminal highlights. */
export type TerminalSearchResults = { index: number; count: number };

export type LinkTarget =
  | { kind: "web"; url: string }
  | { kind: "file"; place: FilePlace };

/** What is on a terminal right now. */
export type TerminalLook = {
  selection: string;
  /** Under the pointer. */
  link: LinkTarget | null;
  /** The program gets the clicks, so selecting needs a key. */
  usesMouse: boolean;
  /** The program can tell pasted text from typed text. */
  bracketedPaste: boolean;
  /** The program draws on the whole screen. */
  fullScreen: boolean;
};

export type TerminalAdapter = {
  open: (parent: HTMLElement) => void;
  /** `onParsed` must always run, or output flow control stalls. */
  write: (data: string, onParsed?: () => void) => void;
  focus: () => void;
  fit: () => void;
  dispose: () => void;
  attachWebgl?: () => boolean;
  detachWebgl?: () => void;
  setOnData?: (handler: (data: string) => void) => void;
  setOnTitleChange?: (handler: (title: string) => void) => void;
  setOnBell?: (handler: () => void) => void;
  setOnCwdChange?: (handler: (cwd: string) => void) => void;
  setOnAttention?: (handler: () => void) => void;
  setOnProgramStatus?: (handler: (event: ProgramStatusEvent) => void) => void;
  paste?: (text: string) => void;
  input?: (data: string) => void;
  look?: () => TerminalLook;
  screen?: () => ScreenLine[];
  selectAll?: () => void;
  search?: (
    term: string,
    direction: TerminalSearchDirection,
    fromLatest: boolean,
  ) => void;
  clearSearch?: () => void;
  setOnSearchResults?: (
    handler: (results: TerminalSearchResults) => void,
  ) => void;
  goToCommand?: (direction: TerminalSearchDirection) => boolean;
  findText?: (text: string, limit: number) => TextFindings;
  countWords?: (words: string[]) => number[];
  collectKeys?: (codes: readonly string[]) => { key: string; lines: number }[];
  reveal?: (match: TextMatch) => void;
  getProposedSize?: () => { cols: number; rows: number };
  applyTheme?: (theme: Record<string, string>) => void;
  applyAppearance?: (appearance: TerminalPresentation) => void;
};

export type TerminalAdapterFactory = (sessionId: string) => TerminalAdapter;

export type RuntimeLifecycle = "idle" | "attached" | "parked" | "disposed";

export type TerminalRuntimeHandle = {
  readonly sessionId: string;
  readonly wrapper: HTMLElement;
  readonly lifecycle: RuntimeLifecycle;
  /** `onParsed` must always run, or output flow control stalls. */
  write: (data: string, onParsed?: () => void) => void;
  focus: () => void;
  fit: () => void;
  attach: (host: HTMLElement) => void;
  detach: () => void;
  dispose: () => void;
  handleWebglContextLoss: () => void;
  setOnData: (handler: (data: string) => void) => void;
  setOnTitleChange: (handler: (title: string) => void) => void;
  setOnBell: (handler: () => void) => void;
  setOnCwdChange: (handler: (cwd: string) => void) => void;
  setOnAttention: (handler: () => void) => void;
  setOnProgramStatus: (handler: (event: ProgramStatusEvent) => void) => void;
  /** Inserts text the way a paste does, honouring bracketed paste mode. */
  paste: (text: string) => void;
  /** Sends keys as if they were typed. */
  input: (data: string) => void;
  /** Null when it is closed. */
  look: () => TerminalLook | null;
  /** What its program shows now, or null when it is closed. */
  screen: () => ScreenLine[] | null;
  selectAll: () => void;
  /** `fromLatest` restarts at the newest output, e.g. when the text changed. */
  search: (
    term: string,
    direction: TerminalSearchDirection,
    fromLatest?: boolean,
  ) => void;
  clearSearch: () => void;
  setOnSearchResults: (
    handler: (results: TerminalSearchResults) => void,
  ) => void;
  /**
   * Shows what was entered before or after what is on top. False while a
   * program draws on the whole screen.
   */
  goToCommand: (direction: TerminalSearchDirection) => boolean;
  /** The newest lines that have `text`, or null when it is closed. */
  findText: (text: string, limit: number) => TextFindings | null;
  /** How many of the newest lines have each word, or null when it is closed. */
  countWords: (words: string[]) => number[] | null;
  /**
   * The issues of these projects in the newest lines, the newest one first, or
   * null when it is closed.
   */
  collectKeys: (
    codes: readonly string[],
  ) => { key: string; lines: number }[] | null;
  /** Selects a match and brings it into view. */
  reveal: (match: TextMatch) => void;
  getProposedSize: () => { cols: number; rows: number };
  applyTheme: (theme: Record<string, string>) => void;
  applyAppearance: (appearance: TerminalPresentation) => void;
  readonly usingWebgl: boolean;
  readonly openCount: number;
};
