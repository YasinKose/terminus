import { Channel, invoke } from "@tauri-apps/api/core";
import { healthCheck } from "./commands";

export type AvailableUpdate = {
  version: string;
  /** False when this copy must be updated by hand, e.g. a `.deb` install. */
  installable: boolean;
};

export type UpdateCheck = {
  currentVersion: string;
  available: AvailableUpdate | null;
};

export type DownloadProgress = { downloaded: number; total: number | null };

export interface UpdatesApi {
  currentVersion: () => Promise<string>;
  check: () => Promise<UpdateCheck>;
  download: (onProgress: (progress: DownloadProgress) => void) => Promise<void>;
  /** Restarts the app; resolves or rejects only when that did not happen. */
  install: () => Promise<void>;
}

export const tauriUpdatesApi: UpdatesApi = {
  currentVersion: async () => (await healthCheck()).version,
  check: () => invoke<UpdateCheck>("update_check"),
  download: (onProgress) => {
    const channel = new Channel<DownloadProgress>();
    channel.onmessage = onProgress;
    return invoke<void>("update_download", { onProgress: channel });
  },
  install: () => invoke<void>("update_install"),
};
