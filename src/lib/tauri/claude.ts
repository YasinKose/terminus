import { invoke } from "@tauri-apps/api/core";
import type { RowState } from "@/features/sessions/rowState";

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
 */
export type ClaudeResume =
  | "started"
  | "running"
  | "busy"
  | "unfinished"
  | "missing";

/** Why a session or terminal fits the request, in Claude's words. */
export type ClaudeMatch = { id: string; why: string | null };

export type ClaudeSearch =
  /** `reply`: what Claude says about them, in the language of the question. */
  | { state: "found"; matches: ClaudeMatch[]; reply: string | null }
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
  state: RowState;
  /** What its program asks or says. */
  message: string | null;
  hidden: boolean;
  /** The one that the user looks at. */
  current: boolean;
  claudeId: string | null;
  /** How many lines of its output have each of the words, never the lines. */
  hits: number[];
};

/** What was said with a text in it; the newest messages first. */
export type ClaudeQuotes = {
  /** How many messages have it. */
  count: number;
  quotes: { text: string; fromUser: boolean }[];
};

export type ClaudeApi = {
  listSessions: (projectId: string) => Promise<ClaudeSessions>;
  /** `unasked`: the user did not press anything for it right now. */
  resume: (
    sessionId: string,
    claudeId: string,
    unasked: boolean,
  ) => Promise<ClaudeResume>;
  sessionOf: (sessionId: string) => Promise<string | null>;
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
   * does. The `hits` of the terminals count the `words`.
   */
  findTerminals: (
    number: number,
    request: string,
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
};

export const tauriClaudeApi: ClaudeApi = {
  listSessions: (projectId) =>
    invoke<ClaudeSessions>("claude_list_sessions", { projectId }),
  resume: (sessionId, claudeId, unasked) =>
    invoke<ClaudeResume>("claude_resume", { sessionId, claudeId, unasked }),
  sessionOf: (sessionId) =>
    invoke<string | null>("claude_session_of", { sessionId }),
  endSession: (claudeId) =>
    invoke<boolean>("claude_end_session", { claudeId }),
  searchSessions: (number, projectId, request, among) =>
    invoke<ClaudeSearch>("claude_search_sessions", {
      number,
      projectId,
      request,
      among,
    }),
  findTerminals: (number, request, words, terminals) =>
    invoke<ClaudeSearch>("claude_find_terminals", {
      number,
      request,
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
};
