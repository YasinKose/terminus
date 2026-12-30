import { homeDir } from "@tauri-apps/api/path";
import { toast } from "sonner";
import { create } from "zustand";
import { addTerminal } from "@/features/sessions/sessionActions";
import { asPasted, askToPaste, shellOf } from "@/features/terminal/paste";
import { useTerminalStore } from "@/features/terminal/terminalStore";
import { reportError } from "@/lib/errors";
import {
  tauriSnippetsApi,
  type MakefileTarget,
  type Snippet,
  type SnippetsApi,
} from "@/lib/tauri/snippets";
import { tauriCommandApi, type CommandApi } from "@/lib/tauri/pty";
import i18n from "@/i18n";

export interface SnippetStoreState {
  projectId: string | null;
  snippets: Snippet[];
  makefileTargets: MakefileTarget[];
  loading: boolean;
  busy: boolean;
  draftName: string;
  draftBody: string;
  setApi: (api: SnippetsApi) => void;
  setCommandApi: (api: CommandApi) => void;
  setDraftName: (name: string) => void;
  setDraftBody: (body: string) => void;
  refresh: (projectId: string | null) => Promise<void>;
  create: () => Promise<boolean>;
  update: (
    id: string,
    name: string,
    body: string,
    description?: string | null,
  ) => Promise<boolean>;
  remove: (id: string) => Promise<boolean>;
  importMakefile: () => Promise<boolean>;
  scanMakefile: () => Promise<void>;
  /** Writes it without running it. Whether it was written. */
  insertIntoSession: (sessionId: string | null, body: string) => Promise<boolean>;
  /**
   * Runs it, or only writes it when the shell does not wait for a command: Enter
   * could answer what another program asks. Whether any of it got there.
   */
  runInSession: (sessionId: string | null, body: string) => Promise<boolean>;
  /**
   * Runs it in a terminal that is opened beside the selected one. `atHome`: in the
   * folder of the user, for what is not about the project. The cmd of Windows
   * would take a program with that name in the project before the one that is meant.
   */
  runInNewTerminal: (
    workspaceId: string,
    body: string,
    options?: { atHome?: boolean },
  ) => Promise<void>;
}

/**
 * Enter comes from who runs it, not from how it was saved. Snippets come with a
 * project too, so keys that hide in one become signs that only can be seen.
 */
const textOf = (body: string) =>
  body
    .replace(/[\r\n]+$/, "")
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, (key) =>
      key === "\u007f"
        ? "\u2421"
        : String.fromCharCode(0x2400 + key.charCodeAt(0)),
    );

/** How long the shell of a new terminal may take to start. */
const START_MS = 20_000;
/** How long one may take to say that it can tell a paste from keys. */
const PASTE_MODE_MS = 2000;

/** Whether the terminal has a shell, once that is known. */
export function hasStarted(sessionId: string): Promise<boolean> {
  return new Promise((resolve) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let stop = () => undefined as void;
    const finish = (value: boolean) => {
      clearTimeout(timer);
      stop();
      resolve(value);
    };
    const look = () => {
      const status = useTerminalStore.getState().sessions[sessionId]?.status;
      if (status && status !== "starting") finish(status === "running");
    };
    timer = setTimeout(() => finish(false), START_MS);
    stop = useTerminalStore.subscribe(look);
    look();
  });
}

/** Lines and tabs are only text for a shell that knows about pasting. */
async function pastedIntoNew(sessionId: string, text: string): Promise<string> {
  const until = Date.now() + PASTE_MODE_MS;
  while (asPasted(sessionId, text).hasKeys && Date.now() < until) {
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  return asPasted(sessionId, text).data;
}

let api: SnippetsApi = tauriSnippetsApi;
let commandApi: CommandApi = tauriCommandApi;
let refreshSequence = 0;
let makefileSequence = 0;

export const useSnippetStore = create<SnippetStoreState>((set, get) => ({
  projectId: null,
  snippets: [],
  makefileTargets: [],
  loading: false,
  busy: false,
  draftName: "",
  draftBody: "",
  setApi: (next) => {
    api = next;
  },
  setCommandApi: (next) => {
    commandApi = next;
  },
  setDraftName: (name) => set({ draftName: name }),
  setDraftBody: (body) => set({ draftBody: body }),
  refresh: async (projectId) => {
    const request = ++refreshSequence;
    if (!projectId) {
      ++makefileSequence;
      set({
        projectId: null,
        snippets: [],
        makefileTargets: [],
        loading: false,
        draftName: "",
        draftBody: "",
      });
      return;
    }
    const changedProject = get().projectId !== projectId;
    if (changedProject) ++makefileSequence;
    set({
      loading: true,
      projectId,
      ...(changedProject
        ? {
            snippets: [],
            makefileTargets: [],
            draftName: "",
            draftBody: "",
          }
        : {}),
    });
    try {
      const snippets = await api.list(projectId);
      if (request !== refreshSequence || get().projectId !== projectId) return;
      set({ snippets, loading: false });
    } catch (error) {
      if (request !== refreshSequence || get().projectId !== projectId) return;
      set({ loading: false, snippets: [] });
      reportError(i18n.t("errors.loadSnippets"), error);
    }
  },
  create: async () => {
    const { projectId, draftName, draftBody, busy } = get();
    if (!projectId || !draftName.trim() || busy) return false;
    ++refreshSequence;
    set({ busy: true, loading: false });
    try {
      const created = await api.create(projectId, draftName.trim(), draftBody);
      if (get().projectId === projectId) {
        set((state) => ({
          snippets: [...state.snippets, created],
          draftName: "",
          draftBody: "",
        }));
      }
      return true;
    } catch (error) {
      reportError(i18n.t("errors.createSnippet"), error);
      return false;
    } finally {
      set({ busy: false });
    }
  },
  update: async (id, name, body, description) => {
    const { projectId, busy } = get();
    const value = name.trim();
    if (!projectId || !value || busy) return false;
    ++refreshSequence;
    set({ busy: true, loading: false });
    try {
      const updated = await api.update(
        projectId,
        id,
        value,
        body,
        description,
      );
      if (get().projectId === projectId) {
        set((state) => ({
          snippets: state.snippets.map((snippet) =>
            snippet.id === id ? updated : snippet,
          ),
        }));
      }
      return true;
    } catch (error) {
      reportError(i18n.t("errors.updateSnippet"), error);
      return false;
    } finally {
      set({ busy: false });
    }
  },
  remove: async (id) => {
    const { projectId, busy } = get();
    if (!projectId || busy) return false;
    ++refreshSequence;
    set({ busy: true, loading: false });
    try {
      await api.delete(projectId, id);
      if (get().projectId === projectId) {
        set((state) => ({
          snippets: state.snippets.filter((snippet) => snippet.id !== id),
        }));
      }
      return true;
    } catch (error) {
      reportError(i18n.t("errors.deleteSnippet"), error);
      return false;
    } finally {
      set({ busy: false });
    }
  },
  scanMakefile: async () => {
    const { projectId } = get();
    if (!projectId) return;
    const request = ++makefileSequence;
    try {
      const makefileTargets = await api.scanMakefile(projectId);
      if (request !== makefileSequence || get().projectId !== projectId) return;
      set({ makefileTargets });
    } catch (error) {
      if (request !== makefileSequence || get().projectId !== projectId) return;
      reportError(i18n.t("errors.scanMakefile"), error);
    }
  },
  importMakefile: async () => {
    const { projectId, busy } = get();
    if (!projectId || busy) return false;
    ++refreshSequence;
    set({ busy: true, loading: false });
    try {
      const created = await api.importMakefile(projectId);
      if (get().projectId === projectId) {
        set((state) => ({ snippets: [...state.snippets, ...created] }));
      }
      return true;
    } catch (error) {
      reportError(i18n.t("errors.importMakefile"), error);
      return false;
    } finally {
      set({ busy: false });
    }
  },
  insertIntoSession: async (sessionId, body) => {
    if (!sessionId) {
      reportError(
        i18n.t("errors.insertSnippet"),
        new Error(i18n.t("errors.noFocusedTerminal")),
      );
      return false;
    }
    const text = textOf(body);
    const { data, hasEnter } = asPasted(sessionId, text);
    if (hasEnter) {
      askToPaste(sessionId, text);
      return false;
    }
    try {
      await commandApi.writePty(sessionId, data);
      return true;
    } catch (error) {
      reportError(i18n.t("errors.insertSnippetTerminal"), error);
      return false;
    }
  },
  runInSession: async (sessionId, body) => {
    if (sessionId) {
      const { data } = asPasted(sessionId, textOf(body));
      const shell = shellOf(sessionId);
      try {
        if (await commandApi.runInPty(sessionId, data, false)) return true;
        // It was meant for the shell that was there.
        if (shellOf(sessionId) !== shell) return false;
      } catch (error) {
        reportError(i18n.t("errors.insertSnippetTerminal"), error);
        return false;
      }
    }
    const isWritten = await get().insertIntoSession(sessionId, body);
    if (isWritten) toast(i18n.t("snippets.onlyWritten"));
    return isWritten;
  },
  runInNewTerminal: async (workspaceId, body, options = {}) => {
    try {
      const sessionId = await addTerminal(
        workspaceId,
        options.atHome ? { leaf: { initialCwd: await homeDir() } } : {},
      );
      if (!sessionId) return;
      let hasRun = await hasStarted(sessionId);
      if (hasRun) {
        const shell = shellOf(sessionId);
        const data = await pastedIntoNew(sessionId, textOf(body));
        // The user can have started another one there meanwhile.
        hasRun =
          shellOf(sessionId) === shell &&
          (await commandApi.runInPty(sessionId, data, true));
      }
      if (!hasRun) toast(i18n.t("snippets.notRun"));
    } catch (error) {
      reportError(i18n.t("errors.runSnippet"), error);
    }
  },
}));
