import { invoke } from "@tauri-apps/api/core";

export type ClaudeSession = {
  id: string;
  title: string | null;
  cwd: string;
  branch: string | null;
  /** Milliseconds since 1970. */
  updatedAt: number;
  /** Open in some terminal right now. */
  running: boolean;
};

export type ClaudeSessions = {
  /** Claude Code was used on this computer. */
  available: boolean;
  sessions: ClaudeSession[];
};

/**
 * `running`: open in some terminal; `busy`: the terminal runs another program;
 * `missing`: Claude no longer has it. Nothing was typed in these cases.
 */
export type ClaudeResume = "started" | "running" | "busy" | "missing";

export type ClaudeApi = {
  listSessions: (projectId: string) => Promise<ClaudeSessions>;
  resume: (sessionId: string, claudeId: string) => Promise<ClaudeResume>;
  sessionOf: (sessionId: string) => Promise<string | null>;
};

export const tauriClaudeApi: ClaudeApi = {
  listSessions: (projectId) =>
    invoke<ClaudeSessions>("claude_list_sessions", { projectId }),
  resume: (sessionId, claudeId) =>
    invoke<ClaudeResume>("claude_resume", { sessionId, claudeId }),
  sessionOf: (sessionId) =>
    invoke<string | null>("claude_session_of", { sessionId }),
};
