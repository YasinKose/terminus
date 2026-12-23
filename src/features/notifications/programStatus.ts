/**
 * Program Status Protocol (OSC 7501): programs such as Claude Code report
 * whether they are working, waiting for the user or done.
 * https://www.superlogical.com/rex/docs/build/program-status
 *
 * Everything in a report is untrusted terminal output.
 */

export type AttentionReason = "blocked" | "finished" | "failed" | "notice";

export type AttentionSignal = {
  /** The most urgent thing the user has not seen yet. */
  waiting: AttentionReason | null;
  /** What just happened, even if something more urgent already waits. */
  news: AttentionReason | null;
};

/** What the terminal saw, in the order the program wrote it. */
export type ProgramStatusEvent =
  | { type: "report"; payload: string }
  | { type: "prompt" }
  | { type: "reset" };

export const PROGRAM_STATUS_REPLY =
  "\u001b]7501;?:states=idle,working,done,blocked,error:kinds=permission,question,auth\u001b\\";

type ProgramState =
  | "idle"
  | "working"
  | "done"
  | "blocked"
  | "error"
  | "clear";

type ProgramReport = {
  id: string;
  state: ProgramState;
  detail: string;
  message: string | null;
};

/** What the program does now, whether or not the user has seen it. */
export type ProgramActivity = {
  state: "working" | "blocked" | "finished" | "failed" | "idle";
  /** What it asks, or how it ended, in its own words. */
  message: string | null;
  /** Milliseconds since 1970. */
  since: number;
};

/** What somebody else knows about a program, such as Claude Code's own files. */
export type ObservedState = "working" | "blocked" | "idle";

/** Why the user should look, and since when. */
export type Wait = { reason: AttentionReason; since: number };

const STATES: ReadonlySet<string> = new Set([
  "idle",
  "working",
  "done",
  "blocked",
  "error",
  "clear",
]);

const ACTIVITIES: Partial<Record<ProgramState, ProgramActivity["state"]>> = {
  idle: "idle",
  working: "working",
  done: "finished",
  blocked: "blocked",
  error: "failed",
};

/** No program can report under this name. */
const OBSERVED = "?";

const REASONS: Partial<Record<ProgramState, AttentionReason>> = {
  blocked: "blocked",
  error: "failed",
  done: "finished",
};

/** Most urgent first. */
const PRIORITY: AttentionReason[] = ["blocked", "failed", "finished"];

const MAX_REPORT_LENGTH = 4096;
const MAX_KEY_LENGTH = 16;
const MAX_ID_LENGTH = 128;
const MAX_RECORDS = 256;
/** Encoded length per text key; the decoded message is limited as well. */
const MAX_TEXT_LENGTH: Record<string, number> = { msg: 2732, title: 256 };
const MAX_TEXT_BYTES = 2048;
const MAX_MESSAGE_LENGTH = 200;
const ID = /^[A-Za-z0-9_.+-]{1,32}(\/[A-Za-z0-9_.+-]{1,32}){0,7}$/;

function decodePlainText(encoded: string): string | null {
  try {
    const bytes = Uint8Array.from(atob(encoded), (char) => char.charCodeAt(0));
    if (bytes.length > MAX_TEXT_BYTES) return null;
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    return /[\u0000-\u001f\u007f-\u009f]/.test(text) ? null : text;
  } catch {
    return null;
  }
}

/** Without the invisible marks that can reorder the text around it. */
function toDisplayText(text: string): string | null {
  const plain = text
    .replace(/[\p{Cf}\p{Zl}\p{Zp}]/gu, "")
    .trim()
    .slice(0, MAX_MESSAGE_LENGTH);
  return plain || null;
}

export function isProgramStatusQuery(payload: string): boolean {
  return payload.trim() === "?";
}

export function parseProgramStatus(payload: string): ProgramReport | null {
  if (payload.length > MAX_REPORT_LENGTH) return null;
  const values = new Map<string, string>();
  for (const pair of payload.split(":")) {
    const separator = pair.indexOf("=");
    if (separator < 0) continue;
    const key = pair.slice(0, separator).trim();
    const value = pair.slice(separator + 1).trim();
    if (key.length > MAX_KEY_LENGTH) return null;
    if (!/^[a-z]+$/.test(key) || !/^[A-Za-z0-9_.,+/=-]*$/.test(value)) {
      // Without its id the report would apply to the whole terminal.
      if (key === "id") return null;
      continue;
    }
    values.set(key, value);
  }

  const state = values.get("state");
  if (state === undefined || !STATES.has(state)) return null;
  const id = values.get("id");
  if (id !== undefined && (id.length > MAX_ID_LENGTH || !ID.test(id))) {
    return null;
  }
  for (const [key, limit] of Object.entries(MAX_TEXT_LENGTH)) {
    const text = values.get(key);
    if (text === undefined) continue;
    if (text.length > limit || decodePlainText(text) === null) return null;
  }
  return {
    id: id ?? "",
    state: state as ProgramState,
    detail: `${values.get("kind") ?? ""}:${values.get("msg") ?? ""}`,
    message: toDisplayText(decodePlainText(values.get("msg") ?? "") ?? ""),
  };
}

export type ProgramStatus = {
  report: (payload: string) => AttentionSignal | null;
  /**
   * For programs that do not report themselves; their own reports always count
   * more. `null`: nothing is known any more.
   */
  observe: (
    state: ObservedState | null,
    since?: number | null,
  ) => AttentionSignal | null;
  /** The program exited or the shell shows its next prompt. */
  programEnded: () => AttentionSignal | null;
  reset: () => AttentionSignal | null;
  /** The user looked at the terminal: what waited so far is no longer news. */
  markSeen: () => void;
  /** A question stays open until it is answered, also when it was seen. */
  wait: () => Wait | null;
  activity: () => ProgramActivity | null;
  size: () => number;
};

/** Current state of the programs in one terminal. */
export function createProgramStatus(): ProgramStatus {
  const records = new Map<
    string,
    Omit<ProgramReport, "id"> & {
      seen: boolean;
      since: number;
      /** What is left of a program that no longer runs. */
      ended?: boolean;
    }
  >();
  /** The program that runs now has reported something itself. */
  let reports = false;
  let current: AttentionReason | null = null;

  const unseen = (): AttentionReason | null => {
    const reasons = new Set(
      [...records.values()]
        .filter(({ seen }) => !seen)
        .map(({ state }) => REASONS[state]),
    );
    return PRIORITY.find((reason) => reasons.has(reason)) ?? null;
  };

  const settle = (news: AttentionReason | null): AttentionSignal | null => {
    const waiting = unseen();
    if (waiting === current && news === null) return null;
    current = waiting;
    return { waiting, news };
  };

  const record = (
    { id, state, detail, message }: ProgramReport,
    since: number,
  ): AttentionSignal | null => {
    const previous = records.get(id);
    // Re-inserting keeps the least recently updated record first.
    records.delete(id);
    if (records.size >= MAX_RECORDS) {
      const oldest = records.keys().next().value;
      if (oldest !== undefined) records.delete(oldest);
    }
    const repeated =
      previous?.state === state && previous.detail === detail && !previous.ended;
    // What a program works on changes all the time.
    const goesOn = repeated || (state === "working" && previous?.state === state);
    records.set(id, {
      state,
      detail,
      message,
      seen: repeated && previous.seen,
      since: goesOn ? previous.since : since,
    });
    return settle(repeated ? null : (REASONS[state] ?? null));
  };

  /** The latest one is what the program shows. */
  const latest = (states: ProgramState[]) =>
    [...records.values()]
      .reverse()
      .find(({ state }) => states.includes(state));

  return {
    report(payload) {
      const report = parseProgramStatus(payload);
      if (!report) return null;
      reports = true;
      records.delete(OBSERVED);
      const { id, state } = report;
      if (state === "clear") {
        for (const key of [...records.keys()]) {
          if (id === "" || key === id || key.startsWith(`${id}/`)) {
            records.delete(key);
          }
        }
        return settle(null);
      }
      return record(report, Date.now());
    },
    observe(state, since) {
      if (reports || state === null) {
        return records.delete(OBSERVED) ? settle(null) : null;
      }
      // One question can follow another between two looks.
      const detail = state === "working" ? "" : String(since ?? "");
      const before = records.get(OBSERVED);
      // Work that ended is news, also when it was too short to be seen. Quiet
      // from the start is not, and neither is a question that was turned down.
      const ended =
        before?.state === "working" ||
        before?.state === "done" ||
        (before?.state === "idle" && before.detail !== detail);
      const now = Date.now();
      return record(
        {
          id: OBSERVED,
          state: state === "idle" && ended ? "done" : state,
          detail,
          message: null,
        },
        Math.min(since ?? now, now),
      );
    },
    programEnded() {
      reports = false;
      records.delete(OBSERVED);
      for (const [id, record] of [...records]) {
        const isResult = record.state === "done" || record.state === "error";
        // The next program there has nothing to do with it.
        if (isResult && !record.seen) record.ended = true;
        else records.delete(id);
      }
      return settle(null);
    },
    reset() {
      reports = false;
      records.clear();
      return settle(null);
    },
    markSeen() {
      for (const [id, record] of [...records]) {
        if (record.ended) records.delete(id);
        else record.seen = true;
      }
      current = null;
    },
    wait() {
      const question = latest(["blocked"]);
      if (question) return { reason: "blocked", since: question.since };
      const reason = unseen();
      // A part that is done can wait while the others go on.
      if (reason === "finished" && latest(["working"])) return null;
      const oldest = [...records.values()].find(
        ({ seen, state }) => !seen && REASONS[state] === reason,
      );
      return reason && oldest ? { reason, since: oldest.since } : null;
    },
    activity() {
      const shown =
        latest(["blocked"]) ??
        latest(["working"]) ??
        latest(["done", "error", "idle"]);
      const state = shown && ACTIVITIES[shown.state];
      if (!state) return null;
      const { message, since } = shown;
      // "Reading a file" changes all the time and says little in a list.
      return { state, message: state === "working" ? null : message, since };
    },
    size: () => records.size,
  };
}
