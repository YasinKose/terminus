import { invoke } from "@tauri-apps/api/core";
import type { ObservedState } from "@/features/notifications/programStatus";
import type { WorkState } from "@/features/sessions/rowState";

export type ClaudeSession = {
  id: string;
  title: string | null;
  cwd: string;
  branch: string | null;
  /** Milliseconds since 1970. */
  updatedAt: number;
  /** Open in some terminal right now. */
  running: boolean;
  /** It can be ended where it is open now, to go on with it here. */
  movable: boolean;
  /** On Windows: only the user can end it where it is open now. */
  closeThere: boolean;
};

/** The session that a running Claude has open, and what it says it does. */
export type ClaudeNow = {
  id: string;
  /** Older versions do not tell. */
  state: ObservedState | null;
  /** Milliseconds since 1970. */
  since: number | null;
};

export type ClaudeSessions = {
  /** Claude Code was used on this computer. */
  available: boolean;
  sessions: ClaudeSession[];
};

/**
 * `running`: open in some terminal; `busy`: the shell is not at its prompt;
 * `unfinished`: the user has typed something there; `missing`: Claude no longer
 * has it. Nothing was typed in these cases.
 *
 * On Windows the shell begins anew with the session. `used`: the user has typed
 * something there, which it would forget; `wrongShell`: not known how this shell
 * does it; `noClaude`: there is no `claude` program.
 */
export type ClaudeResume =
  | "started"
  | "running"
  | "busy"
  | "unfinished"
  | "missing"
  | "used"
  | "wrongShell"
  | "noClaude";

/** Why a session or terminal fits the request, in Claude's words. */
export type ClaudeMatch = { id: string; why: string | null };

export type ClaudeSearch =
  | {
      state: "found";
      matches: ClaudeMatch[];
      /** What Claude says about them, in the language of the question. */
      reply: string | null;
      /** The reply is what the user wants to know; there is nothing to open. */
      isAnswer: boolean;
    }
  | { state: "cancelled" }
  | { state: "timedOut" }
  /** There is no `claude` program to ask. */
  | { state: "noClaude" }
  /** What Claude said instead of an answer. */
  | { state: "failed"; said: string };

/** What Claude is told about a terminal, to find the one that is meant. */
export type OpenTerminal = {
  id: string;
  title: string;
  project: string;
  workspace: string;
  /** Inside the project; of one outside only the name. */
  folder: string | null;
  program: string | null;
  state: WorkState;
  /** Since when, in milliseconds since 1970. */
  since: number | null;
  /** What its program asks or says. */
  message: string | null;
  hidden: boolean;
  /** The one that the user looks at. */
  current: boolean;
  claudeId: string | null;
  /** How many lines of its output have each of the words, never the lines. */
  hits: number[];
};

/** What was asked before, and what Claude replied. */
export type ClaudeRemark = { request: string; reply: string };

export type ClaudeQuote = {
  text: string;
  fromUser: boolean;
  /** Milliseconds since 1970. */
  at: number | null;
};

/** What was said with a text in it; the newest messages first. */
export type ClaudeQuotes = {
  /** How many messages have it. */
  count: number;
  quotes: ClaudeQuote[];
};

/** What a conversation says about a piece of work, such as "ABC-123". */
export type ClaudeMentions = {
  /** The newest message of the user that names it. */
  asked: ClaudeQuote | null;
  /** The newest message of Claude that names it. */
  told: ClaudeQuote | null;
  /** What Claude wrote last, about whatever it was. */
  last: ClaudeQuote | null;
};

/** What the work in a session is, from its record on this computer. */
export type ClaudeRecap = {
  /**
   * Claude Code writes one when the user has been away for a while: what the
   * work is for, how far it is and what comes next.
   */
  summary: ClaudeQuote | null;
  /** What the user wrote last. */
  asked: ClaudeQuote | null;
  /** What Claude wrote last. */
  told: ClaudeQuote | null;
};

export type ClaudeApi = {
  listSessions: (projectId: string) => Promise<ClaudeSessions>;
  /**
   * `unasked`: the user did not press anything for it right now. `startOver`:
   * they were told that the shell begins anew.
   */
  resume: (
    sessionId: string,
    claudeId: string,
    unasked: boolean,
    startOver: boolean,
  ) => Promise<ClaudeResume>;
  sessionOf: (sessionId: string) => Promise<ClaudeNow | null>;
  /** Ends it where it is open now; false when it goes on there. */
  endSession: (claudeId: string) => Promise<boolean>;
  /**
   * Asks the user's own Claude; ends the search before. `number` is higher than
   * that of any earlier search.
   */
  searchSessions: (
    number: number,
    projectId: string,
    request: string,
    among: string[],
  ) => Promise<ClaudeSearch>;
  /**
   * Asks the user's own Claude which terminal is meant, as `searchSessions`
   * does, or what the user wants to know about them. `before` is what was asked
   * just before. The `hits` of the terminals count the `words`.
   */
  findTerminals: (
    number: number,
    request: string,
    before: ClaudeRemark[],
    words: string[],
    terminals: OpenTerminal[],
  ) => Promise<ClaudeSearch>;
  /** Ends the search with this number, and those before it. */
  cancelSearch: (number: number) => Promise<void>;
  /**
   * What was said with `text` in these sessions, by session. Ends the one
   * before; `number` is higher than that of any earlier one.
   */
  findText: (
    number: number,
    ids: string[],
    text: string,
  ) => Promise<Record<string, ClaudeQuotes>>;
  /** What these sessions say about `key`; ends a `findText`, as that does. */
  findMentions: (
    number: number,
    ids: string[],
    key: string,
  ) => Promise<Record<string, ClaudeMentions>>;
  /** Of the session `id` in a terminal. Null when there is no record of it. */
  recap: (sessionId: string, id: string) => Promise<ClaudeRecap | null>;
};

export const tauriClaudeApi: ClaudeApi = {
  listSessions: (projectId) =>
    invoke<ClaudeSessions>("claude_list_sessions", { projectId }),
  resume: (sessionId, claudeId, unasked, startOver) =>
    invoke<ClaudeResume>("claude_resume", {
      sessionId,
      claudeId,
      unasked,
      startOver,
    }),
  sessionOf: (sessionId) =>
    invoke<ClaudeNow | null>("claude_session_of", { sessionId }),
  endSession: (claudeId) =>
    invoke<boolean>("claude_end_session", { claudeId }),
  searchSessions: (number, projectId, request, among) =>
    invoke<ClaudeSearch>("claude_search_sessions", {
      number,
      projectId,
      request,
      among,
    }),
  findTerminals: (number, request, before, words, terminals) =>
    invoke<ClaudeSearch>("claude_find_terminals", {
      number,
      request,
      before,
      words,
      terminals,
    }),
  cancelSearch: (number) => invoke<void>("claude_cancel_search", { number }),
  findText: (number, ids, text) =>
    invoke<Record<string, ClaudeQuotes>>("claude_find_text", {
      number,
      ids,
      text,
    }),
  findMentions: (number, ids, key) =>
    invoke<Record<string, ClaudeMentions>>("claude_find_mentions", {
      number,
      ids,
      key,
    }),
  recap: (sessionId, id) =>
    invoke<ClaudeRecap | null>("claude_recap", { sessionId, id }),
};
