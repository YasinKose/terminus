import { useEffect } from "react";
import { useTranslation } from "react-i18next";
import { reportError } from "@/lib/errors";
import { detectDesktopPlatform } from "@/platform/detection";
import { formatDroppedPaths } from "./droppedPaths";
import { getDefaultTerminalRuntimeRegistryIfInitialized } from "./runtime";

/** Inserts the paths of dropped files into the terminal under the pointer. */
export function insertDroppedPaths(
  paths: string[],
  position: { x: number; y: number },
): void {
  const platform = detectDesktopPlatform();
  // Despite its type, the position is in physical pixels on Windows only.
  const scale = platform === "windows" ? window.devicePixelRatio || 1 : 1;
  const sessionId = document
    .elementFromPoint(position.x / scale, position.y / scale)
    ?.closest("[data-terminus-host]")
    ?.getAttribute("data-terminus-host");
  if (!sessionId) return;
  const text = formatDroppedPaths(paths, platform);
  const runtime =
    getDefaultTerminalRuntimeRegistryIfInitialized()?.get(sessionId);
  if (!text || !runtime) return;
  runtime.paste(text);
  runtime.focus();
}

export function FileDropHost() {
  const { t } = useTranslation();

  useEffect(() => {
    let cancelled = false;
    let unlisten: (() => void) | undefined;
    void (async () => {
      try {
        const { getCurrentWebview } = await import("@tauri-apps/api/webview");
        unlisten = await getCurrentWebview().onDragDropEvent(({ payload }) => {
          if (payload.type === "drop") {
            insertDroppedPaths(payload.paths, payload.position);
          }
        });
        if (cancelled) unlisten();
      } catch (error) {
        if (!cancelled) reportError(t("errors.fileDrop"), error);
      }
    })();
    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, [t]);

  return null;
}
