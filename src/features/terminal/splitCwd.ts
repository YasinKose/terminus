import { useSessionMemory } from "@/features/sessions/sessionMemory";
import { tauriPtyApi, type PtyApi } from "@/lib/tauri/pty";
import { useTerminalStore } from "./terminalStore";

/**
 * Folder for a pane split off `sessionId`: where its shell is right now, else
 * its last known folder, also when it was stopped. An empty string means the
 * project root.
 */
export async function resolveSplitCwd(
  sessionId: string,
  ptyApi: PtyApi = tauriPtyApi,
): Promise<string> {
  const known =
    useTerminalStore.getState().sessions[sessionId]?.cwd ??
    useSessionMemory.getState().entries[sessionId]?.cwd ??
    "";
  try {
    return (await ptyApi.sessionCwd?.(sessionId)) ?? known;
  } catch {
    // The shell already exited; its last known folder is still useful.
    return known;
  }
}
