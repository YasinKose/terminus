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
  /** What it called the user for last. */
  calls: ClaudeCall[];
};

export type ClaudeCall = {
  text: string;
  /** Milliseconds since 1970. */
  at: number;
};

export type ClaudeSessions = {
  /** Claude Code was used on this computer. */
  available: boolean;
  sessions: ClaudeSession[];
};

/**
 * `running`: open in some terminal; `busy`: the shell is not at its prompt;
 * `unfinished`: the user has typed something there; `missing`: Claude no longer
 * has it; `noAnswer`: it runs in a Linux inside Windows, which does not answer
 * now. Nothing was typed in these cases.
 *
 * A shell of Windows itself begins anew with the session. `used`: the user has
 * typed something there, which it would forget; `wrongShell`: not known how this
 * shell does it; `noClaude`: there is no `claude` program.
 */
export type ClaudeResume =
  | "started"
  | "running"
  | "busy"
  | "unfinished"
  | "missing"
  | "used"
  | "wrongShell"
  | "noClaude"
  | "noAnswer";

/** Why a session or terminal fits the request, in Claude's words. */
export type ClaudeMatch = { id: string; why: string | null };

/** What the user wants to have passed on. */
export type ClaudeTell = {
  text: string;
  /** In their own words, and not in those of Claude. */
  isOwn: boolean;
};

export type ClaudeSearch =
  | {
      state: "found";
      matches: ClaudeMatch[];
      /** What Claude says about them, in the language of the question. */
      reply: string | null;
      /** The reply is what the user wants to know; there is nothing to open. */
      isAnswer: boolean;
      /** The user wants this passed on to one of the matches. */
      tell: ClaudeTell | null;
    }
  | { state: "cancelled" }
  | { state: "timedOut" }
  /** There is no `claude` program to ask. */
  | { state: "noClaude" }
  /** This one is too old for this. */
  | { state: "outdated"; program: string }
  /** What Claude said instead of an answer, or how it ended. */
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

export type AgentQuestion = {
  question: string;
  /** A word or two for it. */
  header: string;
  multiSelect: boolean;
  options: { label: string; description: string }[];
  /** Claude Code shows options with a preview in another way. */
  hasPreview: boolean;
};

export type ClaudeAsks =
  | {
      kind: "questions";
      /** Its own name for this question. */
      call: string;
      /** What Claude wrote before it asked. */
      before: string | null;
      questions: AgentQuestion[];
    }
  /** It may not do something by itself; `tool` only when it is certain what. */
  | {
      kind: "permission";
      tool: string | null;
      detail: string | null;
      before: string | null;
    }
  /** Something else that only its terminal shows, such as its settings. */
  | { kind: "dialog" }
  /** Its turn is over, and what it wrote last asks something. */
  | { kind: "text"; text: string };

/** What the Claude in a terminal asks the user right now. */
export type ClaudeLook = {
  /** The session. */
  claude: string;
  /** The program that has it open. */
  process: string | null;
  state: ObservedState | null;
  since: number | null;
  asks: ClaudeAsks | null;
  /** Grows with every key and click there. */
  typed: number;
  /** Something can be written there from here; not on Windows yet. */
  canType: boolean;
};

/** What was seen before something is written, and must still be so. */
export type ClaudeSeen = {
  claude: string;
  process: string;
  /** Null: any state will do in which Claude takes a new message. */
  since: number | null;
};

export type ClaudeKeys =
  | { key: "text"; text: string }
  | { key: "digit"; digit: number }
  | { key: "tab" }
  | { key: "enter" };

/** What came of a question; one answer for each part of it. */
export type ClaudeAnswers = { declined: boolean; answers: string[] };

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
  /**
   * How many messages of the session `id` name each issue of the projects with
   * these codes. It ends no `findText`, as nobody has asked for it.
   */
  countKeys: (id: string, codes: string[]) => Promise<Record<string, number>>;
  /** Of the session `id` in a terminal. Null when there is no record of it. */
  recap: (sessionId: string, id: string) => Promise<ClaudeRecap | null>;
  /** Null when no Claude runs in the terminal. */
  look: (sessionId: string) => Promise<ClaudeLook | null>;
  /**
   * Presses keys for the user in a terminal, if all is still as it was `seen`
   * and they have done nothing there since `typed`. Gives the new number, or
   * null when nothing was written.
   */
  type: (
    sessionId: string,
    seen: ClaudeSeen,
    typed: number,
    keys: ClaudeKeys,
  ) => Promise<number | null>;
  /** Null while the question `call` of the session `claude` is open. */
  answers: (
    sessionId: string,
    claude: string,
    call: string,
  ) => Promise<ClaudeAnswers | null>;
  /**
   * Lets the user's own Claude explain what the one in a terminal asks, as the
   * user sees it. The `number` is as for `searchSessions`; the reply is null when
   * too little is known.
   */
  explain: (
    number: number,
    asked: ClaudeAsks,
    language: "tr" | "en",
  ) => Promise<ClaudeSearch>;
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
  countKeys: (id, codes) =>
    invoke<Record<string, number>>("claude_count_keys", { id, codes }),
  recap: (sessionId, id) =>
    invoke<ClaudeRecap | null>("claude_recap", { sessionId, id }),
  look: (sessionId) => invoke<ClaudeLook | null>("claude_look", { sessionId }),
  type: (sessionId, seen, typed, keys) =>
    invoke<number | null>("claude_type", { sessionId, seen, typed, keys }),
  answers: (sessionId, claude, call) =>
    invoke<ClaudeAnswers | null>("claude_answers", { sessionId, claude, call }),
  explain: (number, asked, language) =>
    invoke<ClaudeSearch>("claude_explain", { number, asked, language }),
};
