const MAX_RECENT = 100;

let recent: string[] = [];

/** The user has looked at it for a while, or went there on purpose. */
export function noteUse(sessionId: string): void {
  recent = [sessionId, ...recent.filter((id) => id !== sessionId)].slice(
    0,
    MAX_RECENT,
  );
}

/** The terminals used last, the latest first; some can be closed by now. */
export function recentTerminals(): readonly string[] {
  return recent;
}

export function resetRecentTerminalsForTests(): void {
  recent = [];
}
