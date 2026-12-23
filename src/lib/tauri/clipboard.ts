import { invoke } from "@tauri-apps/api/core";
import i18n from "@/i18n";
import { reportError } from "@/lib/errors";

/** The text on the clipboard, or null when there is none. */
export function readClipboardText(): Promise<string | null> {
  return invoke("read_clipboard_text");
}

/** Puts a text on the clipboard, and tells whether it is there; failures show a toast. */
export async function copyText(text: string): Promise<boolean> {
  try {
    await invoke<void>("write_clipboard_text", { text });
    return true;
  } catch (error) {
    reportError(i18n.t("errors.copy"), error);
    return false;
  }
}
