import type { ClaudeApi } from "@/lib/tauri/claude";

/** A Claude Code that has nothing, but for what a test gives it. */
export const fakeClaudeApi = (given: Partial<ClaudeApi> = {}): ClaudeApi => ({
  listSessions: async () => ({ available: true, sessions: [] }),
  resume: async () => "started",
  sessionOf: async () => null,
  endSession: async () => true,
  searchSessions: async () => ({ state: "cancelled" }),
  findTerminals: async () => ({ state: "cancelled" }),
  cancelSearch: async () => undefined,
  findText: async () => ({}),
  findMentions: async () => ({}),
  countKeys: async () => ({}),
  recap: async () => null,
  look: async () => null,
  type: async () => null,
  answers: async () => null,
  explain: async () => ({ state: "cancelled" }),
  ...given,
});
