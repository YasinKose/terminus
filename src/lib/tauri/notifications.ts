import { invoke } from "@tauri-apps/api/core";
import type { AttentionReason } from "@/features/notifications/programStatus";

export type TerminalNotification = {
  sessionId: string;
  /** A message has the words of a program. */
  reason: AttentionReason | "message";
  title: string;
  body: string;
};

export interface NotificationsApi {
  notify: (notification: TerminalNotification) => Promise<void>;
}

export const tauriNotificationsApi: NotificationsApi = {
  notify: (input) => invoke<void>("notify_terminal", { input }),
};
