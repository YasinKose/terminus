import { getParkingContainer } from "./parking";
import type { ProgramStatusEvent } from "@/features/notifications/programStatus";
import type { TerminalPresentation } from "@/features/appearance/presets";
import type { TextFindings, TextMatch } from "../findText";
import type { ScreenLine } from "../screen";
import type {
  RuntimeLifecycle,
  TerminalAdapter,
  TerminalLook,
  TerminalRuntimeHandle,
  TerminalSearchDirection,
  TerminalSearchResults,
} from "./types";

export type TerminalRuntimeOptions = {
  sessionId: string;
  adapter: TerminalAdapter;
  document?: Document;
};

/**
 * How long a parked terminal keeps its graphics context. Browsers allow only a
 * few, but moving a pane in the layout also parks it for a moment.
 */
export const WEBGL_RELEASE_MS = 1000;

/** One open per session; React unmount parks via detach — never dispose (xterm is not reusable). */
export class TerminalRuntime implements TerminalRuntimeHandle {
  readonly sessionId: string;
  readonly wrapper: HTMLElement;

  private readonly adapter: TerminalAdapter;
  private readonly doc: Document;
  private _lifecycle: RuntimeLifecycle = "idle";
  private _openCount = 0;
  private _usingWebgl = false;
  private disposed = false;
  private webglReleased = false;
  private webglRelease: ReturnType<typeof setTimeout> | null = null;

  constructor(options: TerminalRuntimeOptions) {
    this.sessionId = options.sessionId;
    this.adapter = options.adapter;
    this.doc = options.document ?? document;
    this.wrapper = this.doc.createElement("div");
    this.wrapper.setAttribute("data-terminus-terminal", this.sessionId);
    this.wrapper.style.width = "100%";
    this.wrapper.style.height = "100%";
    this.wrapper.style.overflow = "hidden";
  }

  get lifecycle(): RuntimeLifecycle {
    return this._lifecycle;
  }

  get openCount(): number {
    return this._openCount;
  }

  get usingWebgl(): boolean {
    return this._usingWebgl;
  }

  attach(host: HTMLElement): void {
    if (this.disposed) {
      throw new Error(`runtime disposed: ${this.sessionId}`);
    }

    if (this._openCount === 0) {
      this.adapter.open(this.wrapper);
      this._openCount = 1;
      this.tryAttachWebgl();
    } else if (this.webglReleased) {
      this.tryAttachWebgl();
    }
    this.cancelWebglRelease();
    this.webglReleased = false;

    if (this.wrapper.parentElement !== host) {
      host.appendChild(this.wrapper);
    }
    this._lifecycle = "attached";
  }

  detach(): void {
    if (this.disposed) {
      return;
    }
    const parking = getParkingContainer(this.doc);
    if (this.wrapper.parentElement !== parking) {
      parking.appendChild(this.wrapper);
    }
    this._lifecycle = "parked";
    this.cancelWebglRelease();
    this.webglRelease = setTimeout(() => {
      this.webglRelease = null;
      this.webglReleased = true;
      this._usingWebgl = false;
      this.adapter.detachWebgl?.();
    }, WEBGL_RELEASE_MS);
  }

  private cancelWebglRelease(): void {
    if (this.webglRelease) clearTimeout(this.webglRelease);
    this.webglRelease = null;
  }

  write(data: string, onParsed?: () => void): void {
    if (this.disposed) {
      onParsed?.();
      return;
    }
    this.adapter.write(data, onParsed);
  }

  focus(): void {
    if (this._lifecycle !== "attached") {
      return;
    }
    this.adapter.focus();
  }

  fit(): void {
    if (this.disposed) {
      return;
    }
    this.adapter.fit();
  }

  setOnData(handler: (data: string) => void): void {
    if (this.disposed) {
      return;
    }
    this.adapter.setOnData?.(handler);
  }

  setOnTitleChange(handler: (title: string) => void): void {
    if (this.disposed) {
      return;
    }
    this.adapter.setOnTitleChange?.(handler);
  }

  setOnBell(handler: () => void): void {
    if (this.disposed) {
      return;
    }
    this.adapter.setOnBell?.(handler);
  }

  setOnAttention(handler: () => void): void {
    if (this.disposed) {
      return;
    }
    this.adapter.setOnAttention?.(handler);
  }

  setOnProgramStatus(handler: (event: ProgramStatusEvent) => void): void {
    if (this.disposed) {
      return;
    }
    this.adapter.setOnProgramStatus?.(handler);
  }

  setOnCwdChange(handler: (cwd: string) => void): void {
    if (this.disposed) {
      return;
    }
    this.adapter.setOnCwdChange?.(handler);
  }

  paste(text: string): void {
    if (this.disposed) {
      return;
    }
    this.adapter.paste?.(text);
  }

  input(data: string): void {
    if (this.disposed) {
      return;
    }
    this.adapter.input?.(data);
  }

  look(): TerminalLook | null {
    if (this.disposed) {
      return null;
    }
    return this.adapter.look?.() ?? null;
  }

  screen(): ScreenLine[] | null {
    if (this.disposed) {
      return null;
    }
    return this.adapter.screen?.() ?? null;
  }

  selectAll(): void {
    if (this.disposed) {
      return;
    }
    this.adapter.selectAll?.();
  }

  search(
    term: string,
    direction: TerminalSearchDirection,
    fromLatest = false,
  ): void {
    if (this.disposed) {
      return;
    }
    this.adapter.search?.(term, direction, fromLatest);
  }

  clearSearch(): void {
    if (this.disposed) {
      return;
    }
    this.adapter.clearSearch?.();
  }

  setOnSearchResults(handler: (results: TerminalSearchResults) => void): void {
    if (this.disposed) {
      return;
    }
    this.adapter.setOnSearchResults?.(handler);
  }

  goToCommand(direction: TerminalSearchDirection): boolean {
    if (this.disposed) {
      return true;
    }
    return this.adapter.goToCommand?.(direction) ?? true;
  }

  findText(text: string, limit: number): TextFindings | null {
    if (this.disposed) {
      return null;
    }
    return this.adapter.findText?.(text, limit) ?? null;
  }

  countWords(words: string[]): number[] | null {
    if (this.disposed) {
      return null;
    }
    return this.adapter.countWords?.(words) ?? null;
  }

  collectKeys(
    codes: readonly string[],
  ): { key: string; lines: number }[] | null {
    if (this.disposed) {
      return null;
    }
    return this.adapter.collectKeys?.(codes) ?? null;
  }

  reveal(match: TextMatch): void {
    if (this.disposed) {
      return;
    }
    this.adapter.reveal?.(match);
  }

  getProposedSize(): { cols: number; rows: number } {
    if (this.disposed) {
      return { cols: 80, rows: 24 };
    }
    return this.adapter.getProposedSize?.() ?? { cols: 80, rows: 24 };
  }

  applyTheme(theme: Record<string, string>): void {
    if (this.disposed) {
      return;
    }
    this.adapter.applyTheme?.(theme);
  }

  applyAppearance(appearance: TerminalPresentation): void {
    if (this.disposed) {
      return;
    }
    if (this.adapter.applyAppearance) {
      this.adapter.applyAppearance(appearance);
      return;
    }
    this.adapter.applyTheme?.(appearance.theme);
  }

  handleWebglContextLoss(): void {
    if (this.disposed) {
      return;
    }
    if (this._usingWebgl && this.adapter.detachWebgl) {
      this.adapter.detachWebgl();
    }
    this._usingWebgl = false;
  }

  dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    this.cancelWebglRelease();
    try {
      if (this._usingWebgl && this.adapter.detachWebgl) {
        this.adapter.detachWebgl();
      }
    } catch {
      /* ignore */
    }
    this._usingWebgl = false;
    try {
      this.adapter.dispose();
    } finally {
      this.wrapper.remove();
      this._lifecycle = "disposed";
    }
  }

  private tryAttachWebgl(): void {
    if (!this.adapter.attachWebgl) {
      this._usingWebgl = false;
      return;
    }
    try {
      this._usingWebgl = this.adapter.attachWebgl() === true;
    } catch {
      this._usingWebgl = false;
      try {
        this.adapter.detachWebgl?.();
      } catch {
        /* ignore */
      }
    }
  }
}
