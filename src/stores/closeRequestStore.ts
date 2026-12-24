import { create } from "zustand";

export type CloseRequest =
  | {
      kind: "terminal";
      sessionId: string;
      workspaceId: string;
      projectId: string;
      title: string;
      /** The user chose to stop it, which is always confirmed. */
      stops?: true;
    }
  | {
      kind: "workspace";
      workspaceId: string;
      projectId: string;
      name: string;
      /** Only these may be ended; another one needs a new answer. */
      terminalIds: string[];
      /** They changed since the user agreed, so a dialog must ask. */
      changed?: true;
    }
  | {
      kind: "project";
      projectId: string;
      name: string;
      terminalIds: string[];
      workspaceCount: number;
    }
  | {
      kind: "application";
      /** The running ones. */
      terminalIds: string[];
      projectCount: number;
      workspaceCount: number;
    };

export type CloseRequestStoreState = {
  request: CloseRequest | null;
  allowExit: boolean;
  requestClose: (request: CloseRequest) => void;
  cancel: () => void;
  clear: () => void;
  setAllowExit: (allow: boolean) => void;
};

export const useCloseRequestStore = create<CloseRequestStoreState>((set) => ({
  request: null,
  allowExit: false,

  requestClose: (request) => set({ request }),
  cancel: () => set({ request: null }),
  clear: () => set({ request: null }),
  setAllowExit: (allow) => set({ allowExit: allow }),
}));

export function resetCloseRequestStoreForTests(): void {
  useCloseRequestStore.setState({ request: null, allowExit: false });
}
