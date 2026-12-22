import { useEffect, useRef, type RefObject } from "react";
import type { PtyApi, PtyEvent } from "@/lib/tauri/pty";
import { tauriPtyApi } from "@/lib/tauri/pty";
import {
  getDefaultTerminalRuntimeRegistry,
  type TerminalRuntimeRegistry,
} from "@/features/terminal/runtime";
import {
  forgetTerminal,
  reportProgramStatus,
  signalAttention,
  signalBell,
} from "@/features/notifications/attention";
import {
  createActivityTracker,
  createThrottledProjector,
  type ActivityTracker,
  type TerminalActivitySnapshot,
} from "./activity";
import { createLiveXtermAdapter } from "./createXtermAdapter";
import { sanitizeTitle } from "./osc";
import { createOutputAcker } from "./outputAck";
import { useTerminalStore } from "./terminalStore";
import { useAppearanceStore } from "@/features/appearance/appearanceStore";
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
  const registryRef = useRef(registryProp ?? ensureDefaultRegistry());
  const ptyRef = useRef(ptyApi);
  const openedRef = useRef(false);
  const resizeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastSizeRef = useRef({ cols, rows });
  const activityRef = useRef<ActivityTracker | null>(null);
  const focusedRef = useRef(focused);

  const ensureSession = useTerminalStore((s) => s.ensureSession);
  const markStarting = useTerminalStore((s) => s.markStarting);
  const markRunning = useTerminalStore((s) => s.markRunning);
  const markExited = useTerminalStore((s) => s.markExited);
  const markError = useTerminalStore((s) => s.markError);
  const setTitle = useTerminalStore((s) => s.setTitle);
  const setForegroundProcessTitle = useTerminalStore(
    (s) => s.setForegroundProcessTitle,
  );
  const setCwd = useTerminalStore((s) => s.setCwd);
  const applyActivity = useTerminalStore((s) => s.applyActivity);

  useEffect(() => {
    ptyRef.current = ptyApi;
  }, [ptyApi]);

  useEffect(() => {
    if (registryProp) {
      registryRef.current = registryProp;
    }
  }, [registryProp]);

  useEffect(() => {
    focusedRef.current = focused;
    activityRef.current?.setFocused(focused);
    useTerminalStore.getState().setFocused(sessionId, focused);
    if (focused) {
      registryRef.current.get(sessionId)?.focus();
    }
  }, [focused, sessionId]);

  useEffect(() => {
    ensureSession(sessionId, projectId);
    markStarting(sessionId);

    const registry = registryRef.current;
    const host = hostRef.current;
    if (!host) return;

    const tracker = createActivityTracker();
    activityRef.current = tracker;
    tracker.setFocused(focusedRef.current);

    const projector = createThrottledProjector<TerminalActivitySnapshot>(
      (snap) => {
        applyActivity(sessionId, snap);
      },
    );

    const unsubActivity = tracker.subscribe((snap) => {
      projector.push(snap);
    });

    const runtime = registry.acquire(sessionId);
    runtime.attach(host);
    if (focusedRef.current) {
      runtime.focus();
    }

    runtime.setOnData((data) => {
      void ptyRef.current.writePty(sessionId, data);
    });

    runtime.setOnTitleChange((title) => {
      setTitle(sessionId, sanitizeTitle(title));
    });

    runtime.setOnBell(() => {
      signalBell(sessionId);
    });

    runtime.setOnAttention(() => {
      signalAttention(sessionId, "notice");
    });

    runtime.setOnProgramStatus((event) => {
      reportProgramStatus(sessionId, event);
    });

    runtime.setOnCwdChange((cwd) => {
      void (async () => {
        try {
          if (!ptyRef.current.validateCwd) {
            if (cwd.startsWith("/")) setCwd(sessionId, cwd);
            return;
          }
          const validated = await ptyRef.current.validateCwd(cwd);
          if (validated) {
            setCwd(sessionId, validated);
          }
        } catch {
          // A stale OSC cwd is ignored; restart keeps the previous validated cwd.
        }
      })();
    });

    const outputParsed = createOutputAcker((seq) => {
      ptyRef.current.ackPty(sessionId, seq).catch(() => {
        // The session was closed while its last output was being parsed.
      });
    });

    const handleEvent = (event: PtyEvent) => {
      switch (event.event) {
        case "started":
          markRunning(sessionId);
          tracker.reset();
          tracker.setFocused(focusedRef.current);
          break;
        case "output":
          runtime.write(event.data.data, () => {
            outputParsed(event.data.seq, event.data.data.length);
          });
          tracker.noteOutput();
          break;
        case "foregroundProcess":
          setForegroundProcessTitle(sessionId, event.data.title);
          break;
        case "exited":
          markExited(sessionId, event.data.code);
          // Reports in the last output are parsed after this event arrives.
          runtime.write("", () => {
            reportProgramStatus(sessionId, { type: "prompt" });
          });
          tracker.markExited();
          projector.flush();
          break;
        case "error":
          markError(sessionId, event.data.error);
          tracker.markExited();
          projector.flush();
          break;
      }
    };

    let cancelled = false;

    const openSession = async () => {
      if (openedRef.current) return;
      openedRef.current = true;
      try {
        const state = await ptyRef.current.openPty(
          {
            sessionId,
            projectId,
            profileId,
            cols: lastSizeRef.current.cols,
            rows: lastSizeRef.current.rows,
            initialCwd,
            tmuxSession,
          },
          handleEvent,
        );
        if (cancelled) return;
        setForegroundProcessTitle(
          sessionId,
          state.foregroundProcessTitle,
        );
        markRunning(sessionId, state.cwd);
      } catch (err) {
        if (cancelled) return;
        openedRef.current = false;
        markError(sessionId, {
          code: "PTY_OPEN_FAILED",
          message: err instanceof Error ? err.message : String(err),
          recoverable: true,
        });
      }
    };

    void openSession();

    const restartSession = async () => {
      const cwd =
        useTerminalStore.getState().sessions[sessionId]?.cwd ?? initialCwd;
      markStarting(sessionId);
      forgetTerminal(sessionId);
      runtime.focus();
      try {
        const state = await ptyRef.current.restartPty(
          {
            sessionId,
            projectId,
            profileId,
            cols: lastSizeRef.current.cols,
            rows: lastSizeRef.current.rows,
            initialCwd: cwd,
            tmuxSession,
          },
          handleEvent,
        );
        if (cancelled) return;
        markRunning(sessionId, state.cwd);
      } catch (err) {
        if (cancelled) return;
        markError(sessionId, {
          code: "PTY_OPEN_FAILED",
          message: err instanceof Error ? err.message : String(err),
          recoverable: true,
        });
      }
    };
    const restart = () => void restartSession();
    if (restartRef) restartRef.current = restart;

    const scheduleResize = () => {
      if (resizeTimerRef.current) {
        clearTimeout(resizeTimerRef.current);
      }
      resizeTimerRef.current = setTimeout(() => {
        resizeTimerRef.current = null;
        requestFitAndResize();
      }, RESIZE_DEBOUNCE_MS);
    };

    const requestFitAndResize = () => {
      const el = hostRef.current;
      if (!el) return;
      if (el.clientWidth <= 0 || el.clientHeight <= 0) {
        return;
      }
      runtime.fit();
      const size = runtime.getProposedSize();
      if (size.cols <= 0 || size.rows <= 0) return;
      if (
        size.cols === lastSizeRef.current.cols &&
        size.rows === lastSizeRef.current.rows
      ) {
        return;
      }
      lastSizeRef.current = size;
      void ptyRef.current.resizePty(sessionId, size.rows, size.cols);
    };

    const onVisibility = () => {
      if (document.visibilityState === "visible") {
        scheduleResize();
      }
    };

    const onHostResizeRequest = () => {
      scheduleResize();
    };

    host.addEventListener("resize-request", onHostResizeRequest);
    host.addEventListener("visibilitychange", onHostResizeRequest);
    document.addEventListener("visibilitychange", onVisibility);

    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== "undefined") {
      ro = new ResizeObserver(() => {
        scheduleResize();
      });
      ro.observe(host);
    }

    scheduleResize();

    return () => {
      cancelled = true;
      if (restartRef?.current === restart) restartRef.current = null;
      if (resizeTimerRef.current) {
        clearTimeout(resizeTimerRef.current);
        resizeTimerRef.current = null;
      }
      host.removeEventListener("resize-request", onHostResizeRequest);
      host.removeEventListener("visibilitychange", onHostResizeRequest);
      document.removeEventListener("visibilitychange", onVisibility);
      ro?.disconnect();
      unsubActivity();
      projector.dispose();
      tracker.dispose();
      activityRef.current = null;
      registry.release(sessionId);
    };
  }, [
    sessionId,
    projectId,
    profileId,
    initialCwd,
    tmuxSession,
    ensureSession,
    markStarting,
    markRunning,
    markExited,
    markError,
    setTitle,
    setForegroundProcessTitle,
    setCwd,
    applyActivity,
    restartRef,
  ]);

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
