import { create } from "zustand";
import {
  areFilesClosing,
  unsavedTabs,
  useEditorStore,
} from "@/features/editor/editorStore";

/** Only the text of these may be lost; another one needs a new answer. */
type DiscardedTabs = string[];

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
      /** The user chose to stop them, which is always confirmed. */
      stops?: true;
    }
  | {
      kind: "project";
      projectId: string;
      name: string;
      terminalIds: string[];
      workspaceCount: number;
      discarded?: DiscardedTabs;
    }
  | {
      kind: "application";
      /** The running ones. */
      terminalIds: string[];
      projectCount: number;
      workspaceCount: number;
      discarded?: DiscardedTabs;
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

  requestClose: (request) => {
    // One question at a time.
    if (useEditorStore.getState().closingTab) return;
    // It closes already, so no answer would change anything.
    if (request.kind === "project" && areFilesClosing(request.projectId)) return;
    set({ request });
  },
  cancel: () => set({ request: null }),
  clear: () => set({ request: null }),
  setAllowExit: (allow) => set({ allowExit: allow }),
}));

/** Files whose text would be lost, and the user has not given it up. */
export function textAtRisk(request: CloseRequest): string[] {
  // Tabs belong to their project, not to a workspace.
  if (request.kind !== "project" && request.kind !== "application") return [];
  const { discarded = [] } = request;
  const unsaved =
    request.kind === "project" ? unsavedTabs(request.projectId) : unsavedTabs();
  return unsaved.filter((id) => !discarded.includes(id));
}

export function resetCloseRequestStoreForTests(): void {
  useCloseRequestStore.setState({ request: null, allowExit: false });
}
