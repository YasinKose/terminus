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
export const shellOf = (sessionId: string) =>
  findLiveSession(runtimeOf(sessionId))?.shell();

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
  askToPaste(sessionId, plain);
}

/**
 * Lets the user see that there are several lines before they are pasted. One
 * question at a time: the answer must not be about another terminal.
 */
export function askToPaste(sessionId: string, text: string): void {
  if (useUiStore.getState().pasteQuestion) return;
  const shell = shellOf(sessionId);
  useUiStore.getState().setPasteQuestion({ sessionId, shell, text });
}

/** The form in which a paste reaches a program, as xterm writes it. */
export function asPasted(sessionId: string, text: string) {
  // The program would take that for the end of the paste, or for a key.
  const plain = text.replace(/\r?\n/g, "\r").replaceAll("\u001b", "\u241b");
  const isMarked = runtimeOf(sessionId)?.look()?.bracketedPaste === true;
  return {
    data: isMarked ? `\u001b[200~${plain}\u001b[201~` : plain,
    /** It would take each line for one that the user has entered. */
    hasEnter: !isMarked && plain.includes("\r"),
    /** It would take them for keys: Enter, and the one that completes. */
    hasKeys: !isMarked && /[\r\t]/.test(plain),
  };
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
