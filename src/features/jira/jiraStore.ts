import { create } from "zustand";
import { errorCode, errorMessage } from "@/lib/errors";
import type { ErrorPayload } from "@/lib/tauri/commands";
import {
  tauriJiraApi,
  type JiraApi,
  type JiraContext,
  type JiraIssue,
  type JiraPage,
  type JiraRow,
  type JiraTab,
  type JiraTarget,
} from "@/lib/tauri/jira";
import type { JiraDraft } from "./prompt";

/** What is older is read again when the view opens or its window comes back. */
const MAX_AGE_MS = 120_000;

/** Of each kind one request runs at a time. */
type Lane = "check" | "list" | "detail";

export type Cached<T> = {
  value: T;
  /** Milliseconds since 1970. */
  at: number;
};

/** A terminal in which Claude is being started with an issue. */
export type JiraStart = {
  /** Null until it is open. */
  terminal: string | null;
  /** Milliseconds since 1970. */
  since: number;
};

export type JiraFailure = {
  /** For the user. */
  reason: string;
  /** Shows more, if it is still there. */
  terminal: string | null;
};

/** An issue as a key of a record. A key of Jira alone can be of any site. */
export const issueId = ({ site, key }: JiraTarget): string =>
  `${site}/browse/${key}`;

export type JiraState = {
  /** Whose Jira all of this is from. */
  context: JiraContext | null;
  tab: JiraTab;
  board: boolean;
  query: string;
  selected: string | null;
  pages: Partial<Record<JiraTab, Cached<JiraPage>>>;
  /**
   * Never that of another issue than the selected one. While none is selected
   * it can still hold the last one.
   */
  detail: Cached<JiraIssue> | null;
  /** What the user has written or chosen for Claude, by the key of the issue. */
  drafts: Record<string, JiraDraft>;
  /** The issue that is to be given to Claude, until its box has the keyboard. */
  giving: string | null;
  /**
   * By `issueId`, as it goes on without the view and with another account. That
   * can take minutes, and none of these issues is given a second time meanwhile.
   */
  starting: Record<string, JiraStart>;
  /** Why the last start of an issue failed, until the next one. By `issueId`. */
  failed: Record<string, JiraFailure>;
  /** The numbers of the requests whose answers still count. */
  pending: Partial<Record<Lane, number>>;
  /** Why something could not be read. What was read before is still here. */
  error: ErrorPayload | null;
  /** Why the selected issue could not be read. `error` too, if only that failed. */
  detailError: ErrorPayload | null;
  /**
   * The user wanted this issue, but it is of another site than the connected
   * one, where its key can name another issue. Nothing is read for it.
   */
  elsewhere: JiraTarget | null;
  /** The view is shown, for an issue or for what it showed last. */
  open(target?: JiraTarget): Promise<void>;
  /** The view is gone. Until it opens again, Jira is asked nothing. */
  close(): void;
  /**
   * Checks whose Jira it is, and then reads again what is too old or could not be
   * read. With `force`, for a user who asks for it, all that is shown.
   */
  refresh(force: boolean): Promise<void>;
  select(key: string | null): Promise<void>;
  /** Selects it, and goes on in the box that gives it to Claude. */
  give(key: string): Promise<void>;
  setDraft(key: string, draft: JiraDraft | null): void;
  changeTab(tab: JiraTab): Promise<void>;
  setQuery(query: string): void;
  setBoard(board: boolean): void;
};

/** What the user has to do before Jira can answer; null when that is nothing. */
export function neededStep(
  error: ErrorPayload | null,
): "install" | "login" | null {
  if (error?.code === "JIRA_MISSING") return "install";
  return error?.code === "JIRA_AUTH" ? "login" : null;
}

/** What the lists know of an issue, from the one that was read last. */
export function rowOf(
  { pages }: Pick<JiraState, "pages">,
  key: string,
): JiraRow | null {
  const rows = Object.values(pages)
    .sort((a, b) => b.at - a.at)
    .flatMap(({ value }) => value.rows);
  return rows.find((row) => row.key === key) ?? null;
}

/** What the second tab is about, as far as it is known. */
export const teamScope = ({ pages }: Pick<JiraState, "pages">) =>
  pages.team?.value.scope ?? "unknown";

/** All that belongs to one account, and goes when another one is connected. */
const NOTHING_READ = {
  pages: {},
  detail: null,
  drafts: {},
} satisfies Partial<JiraState>;

const INITIAL = {
  ...NOTHING_READ,
  context: null,
  tab: "assigned",
  board: false,
  query: "",
  selected: null,
  giving: null,
  starting: {},
  failed: {},
  pending: {},
  error: null,
  detailError: null,
  elsewhere: null,
} satisfies Partial<JiraState>;

/** What is to be done once it is certain whose Jira it is. */
type Wish = {
  target: JiraTarget | null;
  force: boolean;
  /** An account was refused just before; that is not tried without end. */
  isSecond: boolean;
};
const NO_WISH: Wish = { target: null, force: false, isSecond: false };

let api: JiraApi = tauriJiraApi;
export function setJiraApi(next: JiraApi): void {
  api = next;
}
export function getJiraApi(): JiraApi {
  return api;
}

/** That of the last request, of whatever kind. */
let lastNumber = 0;
let isOpen = false;
/** It was checked in this opening whose Jira it is, and nothing speaks against it. */
let isCertain = false;
/** The check that runs, with the reads that follow it. */
let checking: Promise<void> = Promise.resolve();
let wish = NO_WISH;
/** Why the last request of each kind failed, until one succeeds. */
let failures: Partial<Record<Lane, ErrorPayload>> = {};
/** Read again, however new the older data is: the last try has failed. */
const toReadAgain = new Set<Lane>();
/** The highest number that nobody waits for and that Rust may still work on. */
let leftOver = 0;

function without<T>(
  entries: Partial<Record<Lane, T>>,
  lane: Lane,
): Partial<Record<Lane, T>> {
  const { [lane]: _gone, ...others } = entries;
  return others;
}

const shownFailures = () => ({
  error: failures.check ?? failures.list ?? failures.detail ?? null,
  detailError: failures.detail ?? null,
});

function payloadOf(error: unknown): ErrorPayload {
  return errorCode(error)
    ? (error as ErrorPayload)
    : { code: "UNKNOWN", message: errorMessage(error), recoverable: true };
}

function cancel(through: number): void {
  api
    .cancel(through)
    .catch((error) => console.warn("could not end the Jira requests", error));
}

export const useJiraStore = create<JiraState>((set, get) => {
  const begin = (lane: Lane): number => {
    // Also higher than those from before the page was loaded again.
    const number = Math.max(lastNumber + 1, Date.now());
    lastNumber = number;
    set(({ pending }) => ({ pending: { ...pending, [lane]: number } }));
    return number;
  };

  /** Not after the view was closed, or something else was asked for instead. */
  const counts = (lane: Lane, number: number) =>
    get().pending[lane] === number;

  /** Rust would also end an older one that still counts, so not before that. */
  const endLeftOver = () => {
    const isFree = Object.values(get().pending).every((n) => n > leftOver);
    if (leftOver === 0 || !isFree) return;
    cancel(leftOver);
    leftOver = 0;
  };

  const finish = (lane: Lane, result: Partial<JiraState> = {}) => {
    set(({ pending }) => ({
      ...result,
      pending: without(pending, lane),
      ...shownFailures(),
    }));
    endLeftOver();
  };

  const succeed = (lane: Lane, result?: Partial<JiraState>) => {
    failures = without(failures, lane);
    toReadAgain.delete(lane);
    finish(lane, result);
  };

  const fail = (lane: Lane, error: unknown) => {
    const failure = payloadOf(error);
    if (failure.code !== "JIRA_CANCELLED") {
      // Without acli or a login every other request would fail as well.
      const isConnection = lane === "check" || neededStep(failure) !== null;
      if (isConnection) isCertain = false;
      failures = { ...failures, [isConnection ? "check" : lane]: failure };
      toReadAgain.add(lane);
    }
    finish(lane);
  };

  /** Nobody waits for them any more. */
  const abandon = (...lanes: Lane[]) => {
    const { pending } = get();
    const ended = lanes.flatMap((lane) => pending[lane] ?? []);
    if (ended.length === 0) return;
    const others = lanes.reduce<typeof pending>(
      (left, lane) => without(left, lane),
      pending,
    );
    set({ pending: others });
    leftOver = Math.max(leftOver, ...ended);
    endLeftOver();
  };

  const choose = (key: string | null, elsewhere: JiraTarget | null = null) => {
    const { selected, detail } = get();
    if (key !== selected) {
      abandon("detail");
      failures = without(failures, "detail");
      toReadAgain.delete("detail");
    }
    // Kept without a selection: the same issue is often opened again.
    const isKept = key === null || detail?.value.key === key;
    set({
      selected: key,
      elsewhere,
      detail: isKept ? detail : null,
      ...shownFailures(),
    });
  };

  const adopt = (context: JiraContext, wanted: JiraTarget | null) => {
    const { context: known, elsewhere } = get();
    const isSameSite = known?.site === context.site;
    if (!isSameSite || known?.generation !== context.generation) {
      abandon("list", "detail");
      failures = {};
      toReadAgain.clear();
      set({ ...NOTHING_READ, ...shownFailures(), context });
    }
    // The user can have changed to the site that they were told about.
    const target = wanted ?? elsewhere;
    if (target?.site === context.site) choose(target.key);
    // A key names the same issue only on the same site.
    else if (target || !isSameSite) choose(null, target);
  };

  const read = async <T>(
    lane: "list" | "detail",
    isSecond: boolean,
    ask: (number: number) => Promise<T>,
    show: (answer: Cached<T>) => Partial<JiraState>,
  ): Promise<void> => {
    const number = begin(lane);
    let value: T;
    try {
      value = await ask(number);
    } catch (error) {
      if (!counts(lane, number)) return;
      if (isSecond || errorCode(error) !== "JIRA_CONTEXT") {
        fail(lane, error);
        return;
      }
      isCertain = false;
      finish(lane);
      await connect({ force: true, isSecond: true });
      return;
    }
    if (counts(lane, number)) succeed(lane, show({ value, at: Date.now() }));
  };

  const isDue = (lane: "list" | "detail", known?: Cached<unknown> | null) =>
    get().pending[lane] === undefined &&
    (!known || toReadAgain.has(lane) || Date.now() - known.at > MAX_AGE_MS);

  const readPage = async (force = false, isSecond = false): Promise<void> => {
    const { context, tab, pages } = get();
    if (!context || !(force || isDue("list", pages[tab]))) return;
    await read(
      "list",
      isSecond,
      (number) => api.list(context, tab, force, number),
      (page) => ({ pages: { ...get().pages, [tab]: page } }),
    );
  };

  const readDetail = async (force = false, isSecond = false): Promise<void> => {
    const { context, selected, detail } = get();
    if (!context || !selected || !(force || isDue("detail", detail))) return;
    await read(
      "detail",
      isSecond,
      (number) => api.issue(context, selected, number),
      (issue) => ({ detail: issue }),
    );
  };

  const readBoth = async (force: boolean, isSecond = false): Promise<void> => {
    await Promise.all([
      readPage(force, isSecond),
      readDetail(force, isSecond),
    ]);
  };

  const check = async (): Promise<void> => {
    const number = begin("check");
    let context: JiraContext;
    try {
      context = await api.check(number);
    } catch (error) {
      if (!counts("check", number)) return;
      // The rest is still wanted when a later one succeeds.
      wish = { ...wish, isSecond: false };
      fail("check", error);
      return;
    }
    if (!counts("check", number)) return;
    const { target, force, isSecond } = wish;
    wish = NO_WISH;
    isCertain = true;
    succeed("check");
    adopt(context, target);
    await readBoth(force, isSecond);
  };

  /**
   * Checks whose Jira it is, and then reads. Who comes while a check runs waits
   * for that one: a window that comes and goes would never get to an answer.
   */
  const connect = (more: Partial<Wish> = {}): Promise<void> => {
    wish = { ...wish, ...more };
    if (get().pending.check === undefined) checking = check();
    return checking;
  };

  /** For what the user turns to. */
  const turnTo = async (readIt: () => Promise<void>): Promise<void> => {
    if (!isOpen || neededStep(get().error)) return;
    await (isCertain ? readIt() : connect());
  };

  return {
    ...INITIAL,

    open: async (target) => {
      isOpen = true;
      wish = { ...wish, target: target ?? null };
      // What is still here is of the known site, so its issue is shown at once.
      if (target) {
        choose(target.site === get().context?.site ? target.key : null);
      } else {
        set({ elsewhere: null });
      }
      await connect();
    },

    close: () => {
      if (!isOpen) return;
      isOpen = false;
      isCertain = false;
      wish = NO_WISH;
      set({ pending: {}, elsewhere: null, giving: null });
      cancel(lastNumber);
      leftOver = 0;
    },

    refresh: async (force) => {
      if (!isOpen) return;
      if (force) {
        // Another account can be logged in since the last check, and what is
        // still on its way would be shown as that of the one before.
        isCertain = false;
        abandon("list", "detail");
      }
      await connect({ force: force || wish.force });
    },

    select: async (key) => {
      // Not any more what the view was opened for.
      wish = { ...wish, target: null };
      set({ giving: null });
      choose(key);
      if (key) await turnTo(readDetail);
    },

    give: async (key) => {
      const isRead = get().select(key);
      set({ giving: key });
      await isRead;
    },

    setDraft: (key, draft) =>
      set(({ drafts }) => {
        const { [key]: _old, ...others } = drafts;
        return { drafts: draft ? { ...others, [key]: draft } : others };
      }),

    changeTab: async (tab) => {
      if (tab === get().tab) return;
      abandon("list");
      failures = without(failures, "list");
      toReadAgain.delete("list");
      set({ tab, ...shownFailures() });
      await turnTo(readPage);
    },

    setQuery: (query) => set({ query }),
    setBoard: (board) => set({ board }),
  };
});

export function resetJiraStoreForTests(): void {
  api = tauriJiraApi;
  isOpen = false;
  isCertain = false;
  wish = NO_WISH;
  failures = {};
  toReadAgain.clear();
  leftOver = 0;
  useJiraStore.setState(INITIAL);
}
