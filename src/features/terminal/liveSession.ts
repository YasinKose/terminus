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
  /** Resolves when no shell is just being started; one that is has no end. */
  settled: () => Promise<void>;
  setFocused: (focused: boolean) => void;
  resize: (size: { cols: number; rows: number }) => void;
  write: (data: string) => Promise<void>;
  /** Counts the shells that were started here, to tell one from the next. */
  launches: () => number;
  /**
   * The number of the shell that is there now, which no other one has had. One
   * can also take the place of another without a launch, on Windows.
   */
  shell: () => number;
};

const REDRAW_MS = 500;

/** All that were started since the page was loaded. */
let shells = 0;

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

/**
 * What the last program can have left behind means nothing to the next shell:
 * a screen of its own, the mouse, keys and pastes in other forms. Entering that
 * screen first makes leaving it harmless when it was not there.
 */
export const FRESH_MODES =
  "\u001b[?1049h\u001b[?1049l\u001b[?1000;1006l\u001b[!p";

function createLiveSession(
  runtime: TerminalRuntimeHandle,
  pty: PtyApi,
  initialSize: { cols: number; rows: number },
): LiveSession {
  const { sessionId } = runtime;
  const store = useTerminalStore.getState();
  let size = initialSize;
  let opened = false;
  let launches = 0;
  let shell = 0;
  /** The launch whose shell is known to have ended. */
  let endedLaunch = 0;
  /** The last launch whose first shell has started. */
  let startedLaunch = 0;
  let resizedAt = 0;
  let launching = Promise.resolve();

  /** Another one can have the same terminal by now, after it was stopped. */
  const isOver = () => runtime.lifecycle === "disposed";

  const tracker = createActivityTracker();
  const projector = createThrottledProjector<TerminalActivitySnapshot>(
    (snap) => {
      if (!isOver()) store.applyActivity(sessionId, snap);
    },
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
      .validateCwd(cwd, sessionId)
      .then((validated) => {
        if (validated && !isOver()) store.setCwd(sessionId, validated);
      })
      .catch(() => {
        // A stale OSC cwd is ignored; restart keeps the previous validated cwd.
      });
  });

  const outputParsed = createOutputAcker((seq) => {
    if (isOver()) return;
    pty.ackPty(sessionId, seq).catch(() => {
      // The session was closed while its last output was being parsed.
    });
  });

  const programEnded = () => {
    // Reports in the last output are parsed after this event arrives.
    runtime.write("", () => {
      if (!isOver()) reportProgramStatus(sessionId, { type: "prompt" });
    });
  };

  const closing = () =>
    useTerminalStore.getState().sessions[sessionId]?.status === "closing";

  const exited = (code: number | null) => {
    endedLaunch = launches;
    // Who closes it decides what is left; it is no news to the user.
    if (closing()) return;
    store.markExited(sessionId, code);
    programEnded();
    tracker.markExited();
    projector.flush();
  };

  const failed = (error: Parameters<typeof store.markError>[1]) => {
    endedLaunch = launches;
    store.markError(sessionId, error);
    tracker.markExited();
    projector.flush();
  };

  const handleEvent = (event: PtyEvent) => {
    switch (event.event) {
      case "started":
        if (startedLaunch === launches) shell = shells += 1;
        startedLaunch = launches;
        if (closing()) break;
        // After the last output of the shell before it, if there was one. On
        // Windows another one can take its place without a restart.
        runtime.write(FRESH_MODES);
        store.markRunning(sessionId, event.data.cwd);
        tracker.reset();
        break;
      case "output":
        runtime.write(event.data.data, () => {
          outputParsed(event.data.seq, event.data.data.length);
        });
        // Programs draw their screen again for a new size, which is no news.
        if (Date.now() - resizedAt > REDRAW_MS) tracker.noteOutput();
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
    launches += 1;
    shell = shells += 1;
    const launch = launches;
    store.markStarting(sessionId);
    let state: PtySessionState;
    try {
      state = await start(
        { ...options, sessionId, cols: size.cols, rows: size.rows },
        (event) => {
          // The shell before a restart has nothing to say about the new one.
          if (launch === launches && !isOver()) handleEvent(event);
        },
      );
    } catch (error) {
      if (launch !== launches || isOver()) return;
      opened = false;
      failed({
        code: "PTY_OPEN_FAILED",
        message: error instanceof Error ? error.message : String(error),
        recoverable: true,
      });
      return;
    }
    if (isOver() || closing()) {
      // Closed while the shell was starting, so nothing else would end it.
      pty.closePty(sessionId).catch(() => undefined);
      return;
    }
    if (launch !== launches) return;
    // A shell that ran before the page was loaded again does not say so.
    startedLaunch = launch;
    store.setCwd(sessionId, state.cwd);
    // It can end before this answer arrives, which was written before that.
    if (endedLaunch === launch) return;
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
      // A terminal can come on screen while its removal is being saved.
      if (!opened && !closing()) {
        await (launching = launch(pty.openPty, options));
      }
    },
    restart: async (options) => {
      forgetTerminal(sessionId);
      launching = launch(pty.restartPty, {
        ...options,
        initialCwd:
          useTerminalStore.getState().sessions[sessionId]?.cwd ??
          options.initialCwd,
      });
      await launching;
    },
    settled: () => launching,
    setFocused: tracker.setFocused,
    resize: (next) => {
      if (next.cols === size.cols && next.rows === size.rows) return;
      size = next;
      resizedAt = Date.now();
      void pty.resizePty(sessionId, next.rows, next.cols);
    },
    write: (data) => pty.writePty(sessionId, data),
    launches: () => launches,
    shell: () => shell,
  };
}
