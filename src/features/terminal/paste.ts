import { toast } from "sonner";
import i18n from "@/i18n";
import { runsClaude } from "@/features/claude/resume";
import { useUiStore, type PasteRequest } from "@/features/ui/uiStore";
import { reportError } from "@/lib/errors";
import { readClipboardText } from "@/lib/tauri/clipboard";
import { detectDesktopPlatform } from "@/platform/detection";
import { findLiveSession } from "./liveSession";
import { getDefaultTerminalRuntimeRegistryIfInitialized } from "./runtime";
import { useTerminalStore } from "./terminalStore";

const runtimeOf = (sessionId: string) =>
  getDefaultTerminalRuntimeRegistryIfInitialized()?.get(sessionId);

/** Another one when another shell has taken the place of the one before. */
const shellOf = (sessionId: string) =>
  findLiveSession(runtimeOf(sessionId))?.shells();

/**
 * Every paste goes through here. A program that knows about pasting gets the
 * text as it is. Any other takes each line for one that the user has entered,
 * so the user is asked before.
 */
export function pasteText(sessionId: string, text: string): void {
  const runtime = runtimeOf(sessionId);
  const look = runtime?.look();
  if (!runtime || !look) return;
  if (look.bracketedPaste) return runtime.paste(text);
  // Copied together with a command, it would run it.
  const plain = text.replace(/(?:\r\n|\r|\n)$/, "");
  if (look.fullScreen || !/[\r\n]/.test(plain)) return runtime.paste(plain);
  const shell = shellOf(sessionId);
  useUiStore.getState().setPasteQuestion({ sessionId, shell, text: plain });
}

/** The user has seen that there are several lines. */
export function pasteAnyway({ sessionId, shell, text }: PasteRequest): void {
  if (shellOf(sessionId) === shell) runtimeOf(sessionId)?.paste(text);
}

/** Pastes without the keyboard. */
export async function pasteClipboard(sessionId: string): Promise<void> {
  const shell = shellOf(sessionId);
  let text: string | null;
  try {
    text = await readClipboardText();
  } catch (error) {
    reportError(i18n.t("errors.paste"), error);
    return;
  }
  // It was meant for the shell that was there.
  if (shellOf(sessionId) !== shell) return;
  if (text) {
    pasteText(sessionId, text);
  } else if (runsClaude(useTerminalStore.getState().sessions[sessionId])) {
    // It takes a picture from the clipboard itself, with a key of its own.
    const isWindows = detectDesktopPlatform() === "windows";
    runtimeOf(sessionId)?.input(isWindows ? "\u001bv" : "\u0016");
  } else {
    toast(i18n.t("terminal.paste.noText"));
  }
}
