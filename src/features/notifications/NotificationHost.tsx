import { useEffect } from "react";
import { useTranslation } from "react-i18next";
import { useOverlays } from "@/components/ui/overlay-mark";
import { reportError } from "@/lib/errors";
import { openItsQuestion } from "@/features/agents/openQuestions";
import { useEditorStore } from "@/features/editor/editorStore";
import { noteUse } from "@/features/navigation/recentTerminals";
import { useSettingsStore } from "@/features/settings/settingsStore";
import { useUiStore } from "@/features/ui/uiStore";
import { useWorkspaceStore } from "@/features/workspaces/workspaceStore";
import {
  getWatchedPane,
  markPaneSeen,
  noteVisit,
  SEEN_AFTER_MS,
  useAttentionStore,
} from "./attention";
import { goToTerminal } from "./goToTerminal";

/** Follows the window focus, notification clicks and which pane is seen. */
export function NotificationHost() {
  const { t } = useTranslation();
  // These are what getWatchedPane depends on.
  useSettingsStore((s) => s.settingsOpen);
  useEditorStore((s) => s.isOpen && s.covers);
  useUiStore((s) => s.jira !== null);
  useOverlays((s) => s.open);
  useOverlays((s) => s.isNavigating);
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
    const timer = setTimeout(() => noteUse(watched), SEEN_AFTER_MS);
    return () => {
      clearTimeout(timer);
      noteVisit(watched, from);
    };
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
            useUiStore.setState({ finderOpen: false, questions: null });
            useOverlays.setState({ isNavigating: false });
            goToTerminal(payload);
            void openItsQuestion(payload);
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
