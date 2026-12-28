import { create } from "zustand";
import type { JiraTarget } from "@/lib/tauri/jira";
import { tauriSettingsApi, type SettingsApi } from "@/lib/tauri/settings";

export const SESSION_MEMORY_KEY = "sessionMemory";
export const SAVE_AFTER_MS = 2000;
export const RETRY_AFTER_MS = 30_000;
const MAX_TITLE_LENGTH = 200;
const CLAUDE_ID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isClaudeSessionId(value: unknown): value is string {
  return typeof value === "string" && CLAUDE_ID.test(value);
}

/** An issue of Jira that a terminal works on, and nothing more of it. */
export type JiraLink = JiraTarget & { title: string };

/** What is known about a terminal before its shell runs again. */
export type SessionMemory = {
  title?: string;
  /** The Claude session that ran in it. */
  claude?: string;
  claudeTitle?: string;
  /** Imported: continue that session as soon as the terminal is first shown. */
  autoResume?: boolean;
  /** The user stopped it: no shell runs there until they go on with it. */
  stopped?: boolean;
  /** Where the shell of a stopped terminal was. */
  cwd?: string;
  /** Belongs to the terminal, whichever conversation it has open. */
  jira?: JiraLink;
};

type SessionMemoryState = {
  entries: Record<string, SessionMemory>;
  hydrate: (raw: unknown, knownIds: ReadonlySet<string>) => void;
  /** Merges `patch`; a key set to undefined is removed. */
  remember: (sessionId: string, patch: SessionMemory) => void;
  /**
   * Gives an issue to a terminal and takes it from `previous`, at once: no issue
   * has two terminals. False when another one has got it since, or when nothing
   * can be noted any more.
   */
  linkIssue: (
    sessionId: string,
    link: JiraLink,
    previous: string | null,
  ) => boolean;
  forget: (sessionId: string) => void;
  /**
   * Writes pending changes now; they stay pending when that fails. Settles only
   * after a save that is under way, as that one can hold the changes meant here.
   */
  flush: () => Promise<void>;
  /** The app closes its terminals, which says nothing about them. */
  freeze: () => Promise<void>;
  thaw: () => void;
};

let api: Pick<SettingsApi, "saveSetting"> = tauriSettingsApi;
let timer: ReturnType<typeof setTimeout> | null = null;
let dirty = false;
let frozen = false;
/** The last save, while it is under way or waits for the one before it. */
let saving: Promise<void> | null = null;

export function setSessionMemoryApi(
  next: Pick<SettingsApi, "saveSetting">,
): void {
  api = next;
}

const SITE = /^https:\/\/[a-z0-9-]+(?:\.[a-z0-9-]+)+$/;
const ISSUE_KEY = /^[A-Z][A-Z0-9_]*-[0-9]+$/;
const SPACE = /[\s\p{Cc}]+/gu;
/**
 * What nobody sees, or what turns the letters after it around. Three of them
 * belong to letters and emoji.
 */
const UNSEEN =
  /(?![\u200c\u200d\ufe0f])[\p{Default_Ignorable_Code_Point}\p{Bidi_Control}]/gu;

/** One line of a title that others have written. */
const plainTitle = (title: string): string =>
  title
    .replace(SPACE, " ")
    .replace(UNSEEN, "")
    .trim()
    .slice(0, MAX_TITLE_LENGTH)
    // Half of an emoji could not be saved, and nothing else with it.
    .replace(/[\ud800-\udbff]$/, "");

/** Only what belongs to letters that are not there. */
const NOTHING_SEEN = /^[\s\u200c\u200d\ufe0f]*$/;

function parseLink(raw: unknown): JiraLink | null {
  if (typeof raw !== "object" || raw === null) return null;
  const { site, key, title } = raw as Record<string, unknown>;
  if (typeof site !== "string" || !SITE.test(site)) return null;
  if (typeof key !== "string" || !ISSUE_KEY.test(key)) return null;
  if (typeof title !== "string") return null;
  const shown = plainTitle(title);
  // An issue whose title nobody can see is still that issue.
  return { site, key, title: NOTHING_SEEN.test(shown) ? key : shown };
}

const isSameIssue = (link: JiraLink | undefined, { site, key }: JiraTarget) =>
  link?.site === site && link.key === key;

/** The terminal that works on an issue, or that did last. */
export const terminalOf = (
  entries: Record<string, SessionMemory>,
  issue: JiraTarget,
): string | null =>
  Object.keys(entries).find((id) => isSameIssue(entries[id].jira, issue)) ??
  null;

function parseEntry(raw: unknown): SessionMemory | null {
  if (typeof raw !== "object" || raw === null) return null;
  const { title, claude, claudeTitle, autoResume, stopped, cwd, jira } =
    raw as Record<string, unknown>;
  const link = parseLink(jira);
  const entry: SessionMemory = {
    ...(typeof title === "string" && title
      ? { title: title.slice(0, MAX_TITLE_LENGTH) }
      : {}),
    ...(isClaudeSessionId(claude) ? { claude } : {}),
    ...(isClaudeSessionId(claude) && typeof claudeTitle === "string"
      ? { claudeTitle: claudeTitle.slice(0, MAX_TITLE_LENGTH) }
      : {}),
    ...(autoResume === true && isClaudeSessionId(claude)
      ? { autoResume: true }
      : {}),
    ...(stopped === true ? { stopped } : {}),
    ...(stopped === true && typeof cwd === "string" && cwd ? { cwd } : {}),
    ...(link ? { jira: link } : {}),
  };
  return Object.keys(entry).length > 0 ? entry : null;
}

/** Without the issue, and null when nothing else was known. */
function unlinked(entry: SessionMemory): SessionMemory | null {
  const { jira: _issue, ...others } = entry;
  return Object.keys(others).length > 0 ? others : null;
}

function clean(entry: SessionMemory): SessionMemory {
  return Object.fromEntries(
    Object.entries(entry).filter(([, value]) => value !== undefined),
  );
}

export const useSessionMemory = create<SessionMemoryState>((set, get) => {
  const schedule = () => {
    dirty = true;
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => void flushQuietly(), SAVE_AFTER_MS);
  };
  const flushQuietly = () =>
    get()
      .flush()
      .catch((error) => {
        // Only names and resume offers are at stake, and it is tried again.
        console.warn("could not save session memory", error);
      });

  return {
    entries: {},

    hydrate: (raw, knownIds) => {
      const entries: Record<string, SessionMemory> = {};
      if (typeof raw === "object" && raw !== null) {
        for (const [id, value] of Object.entries(raw)) {
          let entry = knownIds.has(id) ? parseEntry(value) : null;
          // The first one keeps it.
          if (entry?.jira && terminalOf(entries, entry.jira)) {
            entry = unlinked(entry);
          }
          if (entry) entries[id] = entry;
        }
      }
      set({ entries });
    },

    remember: (sessionId, patch) => {
      if (frozen) return;
      const current = get().entries[sessionId] ?? {};
      const changed = (Object.keys(patch) as (keyof SessionMemory)[]).some(
        (key) => patch[key] !== current[key],
      );
      if (!changed) return;
      set((s) => ({
        entries: { ...s.entries, [sessionId]: clean({ ...current, ...patch }) },
      }));
      schedule();
    },

    linkIssue: (sessionId, link, previous) => {
      const jira = parseLink(link);
      if (frozen || !jira) return false;
      const { entries } = get();
      const owner = terminalOf(entries, jira);
      // It can also have been closed or unlinked since, and then nobody has it.
      if (owner && owner !== previous && owner !== sessionId) return false;
      const next = { ...entries };
      if (owner) {
        const rest = unlinked(entries[owner]);
        if (rest) next[owner] = rest;
        else delete next[owner];
      }
      next[sessionId] = { ...next[sessionId], jira };
      set({ entries: next });
      schedule();
      return true;
    },

    forget: (sessionId) => {
      if (frozen || !(sessionId in get().entries)) return;
      set((s) => {
        const { [sessionId]: _removed, ...entries } = s.entries;
        return { entries };
      });
      schedule();
    },

    flush: async () => {
      if (timer) clearTimeout(timer);
      timer = null;
      if (!dirty) return saving ?? undefined;
      dirty = false;
      // One after the other: an older one that ends later would undo a newer.
      const write = () => api.saveSetting(SESSION_MEMORY_KEY, get().entries);
      const save = saving ? saving.then(write, write) : write();
      saving = save;
      try {
        await save;
      } catch (error) {
        dirty = true;
        if (!frozen) {
          timer ??= setTimeout(() => void flushQuietly(), RETRY_AFTER_MS);
        }
        throw error;
      } finally {
        if (saving === save) saving = null;
      }
    },

    freeze: async () => {
      frozen = true;
      await flushQuietly();
    },

    thaw: () => {
      frozen = false;
      if (dirty) schedule();
    },
  };
});

export function resetSessionMemoryForTests(): void {
  if (timer) clearTimeout(timer);
  timer = null;
  dirty = false;
  frozen = false;
  saving = null;
  api = tauriSettingsApi;
  useSessionMemory.setState({ entries: {} });
}
