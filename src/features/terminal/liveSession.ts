import type {
  OpenPtyRequest,
  PtyApi,
  PtyEvent,
  PtySessionState,
} from "@/lib/tauri/pty";
import {
  forgetTerminal,
  reportProgramStatus,
  signalAttention,
  signalBell,
} from "@/features/notifications/attention";
import type { TerminalRuntimeHandle } from "@/features/terminal/runtime";
import {
  createActivityTracker,
  createThrottledProjector,
  type TerminalActivitySnapshot,
} from "./activity";
import { sanitizeTitle } from "./osc";
import { createOutputAcker } from "./outputAck";
import { useTerminalStore } from "./terminalStore";

export type LaunchOptions = Omit<OpenPtyRequest, "sessionId" | "cols" | "rows">;

/**
 * The part of a terminal that goes on while no panel shows it: its shell, its
 * state and what its program reports. Lives as long as the runtime.
 */
export type LiveSession = {
  /** Starts the shell, or does nothing when it was started before. */
  open: (options: LaunchOptions) => Promise<void>;
  restart: (options: LaunchOptions) => Promise<void>;
  setFocused: (focused: boolean) => void;
  resize: (size: { cols: number; rows: number }) => void;
  write: (data: string) => Promise<void>;
  /** True once the output has paused, as at a prompt; false if it goes on. */
  whenQuiet: () => Promise<boolean>;
};

const REDRAW_MS = 500;
const QUIET_MS = 300;
const MAX_QUIET_WAIT_MS = 4000;
const QUIET_CHECK_MS = 100;

const liveSessions = new WeakMap<TerminalRuntimeHandle, LiveSession>();

export function getLiveSession(
  runtime: TerminalRuntimeHandle,
  pty: PtyApi,
  initialSize: { cols: number; rows: number },
): LiveSession {
  let live = liveSessions.get(runtime);
  if (!live) {
    live = createLiveSession(runtime, pty, initialSize);
    liveSessions.set(runtime, live);
  }
  return live;
}

export function findLiveSession(
  runtime: TerminalRuntimeHandle | null | undefined,
): LiveSession | null {
  return (runtime && liveSessions.get(runtime)) ?? null;
}

function createLiveSession(
  runtime: TerminalRuntimeHandle,
  pty: PtyApi,
  initialSize: { cols: number; rows: number },
): LiveSession {
  const { sessionId } = runtime;
  const store = useTerminalStore.getState();
  let size = initialSize;
  let opened = false;
  let lastOutputAt: number | null = null;
  let resizedAt = 0;

  const tracker = createActivityTracker();
  const projector = createThrottledProjector<TerminalActivitySnapshot>((snap) =>
    store.applyActivity(sessionId, snap),
  );
  tracker.subscribe(projector.push);

  runtime.setOnData((data) => void pty.writePty(sessionId, data));
  runtime.setOnTitleChange((title) =>
    store.setTitle(sessionId, sanitizeTitle(title)),
  );
  runtime.setOnBell(() => signalBell(sessionId));
  runtime.setOnAttention(() => signalAttention(sessionId, "notice"));
  runtime.setOnProgramStatus((event) => reportProgramStatus(sessionId, event));
  runtime.setOnCwdChange((cwd) => {
    pty
      .validateCwd(cwd)
      .then((validated) => {
        if (validated) store.setCwd(sessionId, validated);
      })
      .catch(() => {
        // A stale OSC cwd is ignored; restart keeps the previous validated cwd.
      });
  });

  const outputParsed = createOutputAcker((seq) => {
    pty.ackPty(sessionId, seq).catch(() => {
      // The session was closed while its last output was being parsed.
    });
  });

  const programEnded = () => {
    // Reports in the last output are parsed after this event arrives.
    runtime.write("", () => reportProgramStatus(sessionId, { type: "prompt" }));
  };

  const exited = (code: number | null) => {
    store.markExited(sessionId, code);
    programEnded();
    tracker.markExited();
    projector.flush();
  };

  const failed = (error: Parameters<typeof store.markError>[1]) => {
    store.markError(sessionId, error);
    tracker.markExited();
    projector.flush();
  };

  const handleEvent = (event: PtyEvent) => {
    switch (event.event) {
      case "started":
        store.markRunning(sessionId);
        tracker.reset();
        break;
      case "output":
        runtime.write(event.data.data, () => {
          outputParsed(event.data.seq, event.data.data.length);
        });
        lastOutputAt = Date.now();
        // Programs draw their screen again for a new size, which is no news.
        if (lastOutputAt - resizedAt > REDRAW_MS) tracker.noteOutput();
        break;
      case "foregroundProcess":
        store.setForegroundProcessTitle(sessionId, event.data.title);
        // Not every shell marks its prompt, so a program that was killed
        // would otherwise seem to wait forever.
        if (event.data.title === null) programEnded();
        break;
      case "exited":
        exited(event.data.code);
        break;
      case "error":
        failed(event.data.error);
        break;
    }
  };

  const launch = async (
    start: PtyApi["openPty"],
    options: LaunchOptions,
  ): Promise<void> => {
    opened = true;
    lastOutputAt = null;
    store.markStarting(sessionId);
    let state: PtySessionState;
    try {
      state = await start(
        { ...options, sessionId, cols: size.cols, rows: size.rows },
        handleEvent,
      );
    } catch (error) {
      opened = false;
      failed({
        code: "PTY_OPEN_FAILED",
        message: error instanceof Error ? error.message : String(error),
        recoverable: true,
      });
      return;
    }
    if (runtime.lifecycle === "disposed") {
      // Closed while the shell was starting, so nothing else would end it.
      pty.closePty(sessionId).catch(() => undefined);
      return;
    }
    store.setForegroundProcessTitle(sessionId, state.foregroundProcessTitle);
    store.markRunning(sessionId, state.cwd);
    if (typeof state.lifecycle === "object") {
      if ("exited" in state.lifecycle) exited(state.lifecycle.exited.code);
      else {
        failed({
          code: "PTY_FAILED",
          message: state.lifecycle.error.message,
          recoverable: true,
        });
      }
    }
  };

  return {
    open: async (options) => {
      if (!opened) await launch(pty.openPty, options);
    },
    restart: async (options) => {
      forgetTerminal(sessionId);
      await launch(pty.restartPty, {
        ...options,
        initialCwd:
          useTerminalStore.getState().sessions[sessionId]?.cwd ??
          options.initialCwd,
      });
    },
    setFocused: tracker.setFocused,
    resize: (next) => {
      if (next.cols === size.cols && next.rows === size.rows) return;
      size = next;
      resizedAt = Date.now();
      void pty.resizePty(sessionId, next.rows, next.cols);
    },
    write: (data) => pty.writePty(sessionId, data),
    whenQuiet: () =>
      new Promise((resolve) => {
        const deadline = Date.now() + MAX_QUIET_WAIT_MS;
        const check = () => {
          const now = Date.now();
          const quiet = lastOutputAt !== null && now - lastOutputAt >= QUIET_MS;
          if (quiet || now >= deadline) resolve(quiet);
          else setTimeout(check, QUIET_CHECK_MS);
        };
        check();
      }),
  };
}
