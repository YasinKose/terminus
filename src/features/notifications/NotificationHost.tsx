import { useEffect } from "react";
import { useTranslation } from "react-i18next";
import { useOverlays } from "@/components/ui/overlay-mark";
import { reportError } from "@/lib/errors";
import { useSettingsStore } from "@/features/settings/settingsStore";
import { useSourcePreviewStore } from "@/features/source-preview/sourcePreviewStore";
import { useUiStore } from "@/features/ui/uiStore";
import { useWorkspaceStore } from "@/features/workspaces/workspaceStore";
import {
  getWatchedPane,
  markPaneSeen,
  noteVisit,
  SEEN_AFTER_MS,
  useAttentionStore,
} from "./attention";
import { openTerminal } from "./openTerminal";

/** Follows the window focus, notification clicks and which pane is seen. */
export function NotificationHost() {
  const { t } = useTranslation();
  // These are what getWatchedPane depends on.
  useSettingsStore((s) => s.settingsOpen);
  useSourcePreviewStore((s) => s.active);
  useOverlays((s) => s.open);
  useWorkspaceStore((s) => s.activeWorkspaceId);
  useWorkspaceStore((s) => s.workspaces);
  useUiStore((s) => s.focusedPanes);
  useAttentionStore((s) => s.windowActive);
  const waiting = useAttentionStore((s) => s.waiting);
  const snoozed = useAttentionStore((s) => s.snoozed);

  const watched = getWatchedPane();
  const unseen =
    watched !== null && (watched in waiting || watched in snoozed)
      ? watched
      : null;

  useEffect(() => {
    if (watched === null) return;
    const from = Date.now();
    return () => noteVisit(watched, from);
  }, [watched]);

  useEffect(() => {
    if (unseen === null) return;
    const timer = setTimeout(() => markPaneSeen(unseen), SEEN_AFTER_MS);
    return () => clearTimeout(timer);
  }, [unseen]);

  useEffect(() => {
    let cancelled = false;
    const stops: Array<() => void> = [];
    const keep = (stop: () => void) => {
      if (cancelled) stop();
      else stops.push(stop);
    };
    void (async () => {
      try {
        const { getCurrentWindow } = await import("@tauri-apps/api/window");
        const win = getCurrentWindow();
        keep(
          await win.onFocusChanged(({ payload }) => {
            useAttentionStore.setState({ windowActive: payload });
          }),
        );
        keep(
          await win.listen<string>("notification-opened", ({ payload }) => {
            // What is being looked for no longer counts, nor what it shows.
            useUiStore.setState({ finderOpen: false, previewed: null });
            openTerminal(payload).catch((error) =>
              reportError(t("errors.openTerminal"), error),
            );
          }),
        );
        const windowActive = await win.isFocused();
        if (!cancelled) useAttentionStore.setState({ windowActive });
      } catch (error) {
        if (!cancelled) reportError(t("errors.notifications"), error);
      }
    })();
    return () => {
      cancelled = true;
      for (const stop of stops) stop();
    };
  }, [t]);

  return null;
}
