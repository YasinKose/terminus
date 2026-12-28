import { useEffect, useRef, type RefObject } from "react";
import type { PtyApi } from "@/lib/tauri/pty";
import { tauriPtyApi } from "@/lib/tauri/pty";
import {
  getDefaultTerminalRuntimeRegistry,
  type TerminalRuntimeRegistry,
} from "@/features/terminal/runtime";
import { createLiveXtermAdapter } from "./createXtermAdapter";
import {
  getLiveSession,
  type LaunchOptions,
  type LiveSession,
} from "./liveSession";
import { pasteText } from "./paste";
import { mayTakeKeyboard } from "./mayTakeKeyboard";
import { useTerminalStore } from "./terminalStore";
import { useAppearanceStore } from "@/features/appearance/appearanceStore";
import { useSettingsStore } from "@/features/settings/settingsStore";
import { useUiStore } from "@/features/ui/uiStore";
import { terminalPresentationFromAppearance } from "@/features/appearance/presets";

const RESIZE_DEBOUNCE_MS = 80;
const DEFAULT_COLS = 80;
const DEFAULT_ROWS = 24;

export type TerminalHostProps = {
  sessionId: string;
  projectId: string;
  profileId?: string | null;
  initialCwd?: string | null;
  tmuxSession?: string | null;
  cols?: number;
  rows?: number;
  focused?: boolean;
  registry?: TerminalRuntimeRegistry;
  ptyApi?: PtyApi;
  /** Filled while mounted; starts a fresh shell in the same terminal. */
  restartRef?: RefObject<(() => void) | null>;
  className?: string;
};

function ensureDefaultRegistry(): TerminalRuntimeRegistry {
  return getDefaultTerminalRuntimeRegistry((sessionId) =>
    createLiveXtermAdapter(sessionId, {
      appearance: terminalPresentationFromAppearance(
        useAppearanceStore.getState().appearance,
      ),
      optionAsMeta: () => useSettingsStore.getState().optionAsMeta,
      onPaste: (text) => pasteText(sessionId, text),
    }),
  );
}

export function TerminalHost({
  sessionId,
  projectId,
  profileId = null,
  initialCwd = null,
  tmuxSession = null,
  cols = DEFAULT_COLS,
  rows = DEFAULT_ROWS,
  focused = false,
  registry: registryProp,
  ptyApi = tauriPtyApi,
  restartRef,
  className,
}: TerminalHostProps) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const registry = registryProp ?? ensureDefaultRegistry();
  const liveRef = useRef<LiveSession | null>(null);
  const focusedRef = useRef(focused);
  // Only read when a shell starts, so a change never remounts the terminal.
  const launchRef = useRef<LaunchOptions>({ projectId });
  const initialSizeRef = useRef({ cols, rows });
  const isPreview = useUiStore((s) => s.previewed !== null);
  const waitsRef = useRef(false);

  useEffect(() => {
    launchRef.current = { projectId, profileId, initialCwd, tmuxSession };
    useTerminalStore.getState().ensureSession(sessionId, projectId);
  }, [sessionId, projectId, profileId, initialCwd, tmuxSession]);

  useEffect(() => {
    focusedRef.current = focused;
    liveRef.current?.setFocused(focused);
    useTerminalStore.getState().setFocused(sessionId, focused);
    if (focused && mayTakeKeyboard()) registry.get(sessionId)?.focus();
  }, [focused, registry, sessionId]);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;

    const runtime = registry.acquire(sessionId);
    const live = getLiveSession(runtime, ptyApi, initialSizeRef.current);
    liveRef.current = live;
    live.setFocused(focusedRef.current);
    runtime.attach(host);
    if (focusedRef.current && mayTakeKeyboard()) runtime.focus();
    // A look at terminals starts none of them; that waits until one is chosen.
    waitsRef.current = useUiStore.getState().previewed !== null;
    if (!waitsRef.current) void live.open(launchRef.current);

    const restart = () => {
      runtime.focus();
      void live.restart(launchRef.current);
    };
    if (restartRef) restartRef.current = restart;

    let resizeTimer: ReturnType<typeof setTimeout> | null = null;
    const fitAndResize = () => {
      if (host.clientWidth <= 0 || host.clientHeight <= 0) return;
      runtime.fit();
      const size = runtime.getProposedSize();
      if (size.cols > 0 && size.rows > 0) live.resize(size);
    };
    const scheduleResize = () => {
      if (resizeTimer) clearTimeout(resizeTimer);
      resizeTimer = setTimeout(fitAndResize, RESIZE_DEBOUNCE_MS);
    };
    const onVisibility = () => {
      if (document.visibilityState === "visible") scheduleResize();
    };

    host.addEventListener("resize-request", scheduleResize);
    document.addEventListener("visibilitychange", onVisibility);
    let observer: ResizeObserver | null = null;
    if (typeof ResizeObserver !== "undefined") {
      observer = new ResizeObserver(scheduleResize);
      observer.observe(host);
    }
    scheduleResize();

    return () => {
      if (restartRef?.current === restart) restartRef.current = null;
      if (resizeTimer) clearTimeout(resizeTimer);
      host.removeEventListener("resize-request", scheduleResize);
      document.removeEventListener("visibilitychange", onVisibility);
      observer?.disconnect();
      live.setFocused(false);
      liveRef.current = null;
      registry.release(sessionId);
    };
  }, [ptyApi, registry, restartRef, sessionId]);

  useEffect(() => {
    if (isPreview || !waitsRef.current) return;
    waitsRef.current = false;
    void liveRef.current?.open(launchRef.current);
  }, [isPreview]);

  return (
    <div
      ref={hostRef}
      data-terminus-host={sessionId}
      className={
        className ??
        "terminus-terminal-host h-full min-h-0 w-full min-w-0 overflow-hidden"
      }
    />
  );
}
