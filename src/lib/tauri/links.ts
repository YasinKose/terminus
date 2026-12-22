import { invoke } from "@tauri-apps/api/core";
import i18n from "@/i18n";
import { reportError } from "@/lib/errors";

/** Opens an http(s) page in the default browser; failures show a toast. */
export function openWebUrl(url: string): void {
  invoke<void>("open_web_url", { url }).catch((error) => {
    reportError(i18n.t("errors.openLink"), error);
  });
}
