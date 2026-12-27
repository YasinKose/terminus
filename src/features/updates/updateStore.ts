import { freezeSessions } from "@/features/claude/resume";
import { unsavedTabs } from "@/features/editor/editorStore";
import { useSessionMemory } from "@/features/sessions/sessionMemory";
import { create } from "zustand";
import { closesSettled } from "@/stores/executeClose";
import { errorMessage } from "@/lib/errors";
import {
  tauriUpdatesApi,
  type AvailableUpdate,
  type UpdatesApi,
} from "@/lib/tauri/updates";

export type UpdatePhase =
  | "idle"
  | "checking"
  | "upToDate"
  | "available"
  | "downloading"
  | "ready"
  | "installing";

export type UpdateStoreState = {
  phase: UpdatePhase;
  currentVersion: string | null;
  update: AvailableUpdate | null;
  /** 0–1, or null while the size is unknown. */
  progress: number | null;
  error: string | null;
  dialogOpen: boolean;
  setApi: (api: UpdatesApi) => void;
  loadCurrentVersion: () => Promise<void>;
  check: () => Promise<void>;
  download: () => Promise<void>;
  /**
   * Terminus starts again after it. So it installs nothing, and gives the files,
   * when text would be lost that is not in `givenUp`.
   */
  install: (givenUp?: string[]) => Promise<string[]>;
  setDialogOpen: (open: boolean) => void;
};

let api: UpdatesApi = tauriUpdatesApi;

const INITIAL = {
  phase: "idle",
  currentVersion: null,
  update: null,
  progress: null,
  error: null,
  dialogOpen: false,
} as const;

export const useUpdateStore = create<UpdateStoreState>((set, get) => ({
  ...INITIAL,

  setApi: (next) => {
    api = next;
  },

  loadCurrentVersion: async () => {
    if (get().currentVersion) return;
    try {
      set({ currentVersion: await api.currentVersion() });
    } catch (error) {
      set({ error: errorMessage(error) });
    }
  },

  check: async () => {
    const { phase } = get();
    if (phase !== "idle" && phase !== "upToDate" && phase !== "available") {
      return;
    }
    set({ phase: "checking", error: null });
    try {
      const { currentVersion, available } = await api.check();
      set({
        currentVersion,
        update: available,
        phase: available ? "available" : "upToDate",
      });
    } catch (error) {
      set({ phase, error: errorMessage(error) });
    }
  },

  download: async () => {
    if (get().phase !== "available") return;
    set({ phase: "downloading", progress: null, error: null });
    try {
      await api.download(({ downloaded, total }) => {
        set({ progress: total ? Math.min(downloaded / total, 1) : null });
      });
      set({ phase: "ready", dialogOpen: true });
    } catch (error) {
      set({ phase: "available", error: errorMessage(error) });
    }
  },

  install: async (givenUp = []) => {
    if (get().phase !== "ready") return [];
    set({ phase: "installing", error: null });
    try {
      // Installing ends every terminal and restarts the app.
      await closesSettled();
      // A project that could not be closed has kept its files.
      const atRisk = unsavedTabs().filter((id) => !givenUp.includes(id));
      if (atRisk.length > 0) {
        set({ phase: "ready" });
        return atRisk;
      }
      await freezeSessions();
      await api.install();
    } catch (error) {
      useSessionMemory.getState().thaw();
      set({ phase: "ready", error: errorMessage(error) });
    }
    return [];
  },

  setDialogOpen: (dialogOpen) => {
    if (!dialogOpen && get().phase === "installing") return;
    set({ dialogOpen });
  },
}));

export function resetUpdateStoreForTests(): void {
  useUpdateStore.setState(INITIAL);
}
