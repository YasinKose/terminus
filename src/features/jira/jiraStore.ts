import { create } from "zustand";
import { useSettingsStore } from "@/features/settings/settingsStore";
import { errorCode, errorMessage } from "@/lib/errors";
import type { ErrorPayload } from "@/lib/tauri/commands";
import {
  tauriJiraApi,
  type JiraApi,
  type JiraContext,
  type JiraIssue,
  type JiraPage,
  type JiraRow,
  type JiraStatus,
  type JiraTab,
  type JiraTarget,
} from "@/lib/tauri/jira";
import { projectOf, projectsToRead, takes } from "./boardColumns";
import { findIssues } from "./groupIssues";
import {
  sayMoved,
  sayNotMoved,
  sayQuestionGone,
  sayUnknown,
  sentenceOfJira,
  statusInJira,
  takeBackUnknown,
} from "./moveNews";
import type { JiraDraft } from "./prompt";

/** What is older is read again when the view opens or its window comes back. */
const MAX_AGE_MS = 120_000;

/** Of each kind one request runs at a time. */
type Lane =
  | "check"
  | "list"
  | "detail"
  | "statuses"
  | "move"
  /** An issue whose change nobody has seen, while another one is selected. */
  | "moved";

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

/** A change of status that was confirmed, until the user knows what came of it. */
export type JiraMove = JiraTarget & {
  /** It is nobody else's: others can see another issue, or none. */
  account: number;
  /** The status that the issue is to get. */
  to: string;
  state:
    | "sending"
    /**
     * The view was closed meanwhile, or another account was logged in, so nobody
     * has looked at the issue since.
     */
    | "sent"
    /** Nothing has changed, and `error` says why. */
    | "refused"
    /** Jira may have changed it or not. */
    | "unknown";
  /** It can hold a sentence of Jira also when it is not known what happened. */
  error: ErrorPayload | null;
  /** The other status that it had when it was read since. */
  found: string | null;
  /** The user was told that nobody knows it, as it could not be read. */
  isAnnounced: boolean;
};

/** An issue as a key of a record. A key of Jira alone can be of any site. */
export const issueId = ({ site, key }: JiraTarget): string =>
  `${site}/browse/${key}`;

/** A change as a key of a record. */
export const moveId = ({
  account,
  ...issue
}: JiraTarget & { account: number }): string => `${account} ${issueId(issue)}`;

/** A card of the board that the user has taken up. */
export type TakenCard = {
  key: string;
  /** The name of the status that it had then. */
  from: string;
};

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
  /** Why the last start of an issue failed. By `issueId`, see `noteFailure`. */
  failed: Record<string, JiraFailure>;
  /**
   * What statuses there are in a project of Jira, by its key, as far as it was
   * asked for.
   */
  projectStatuses: Record<string, JiraStatus[]>;
  /** Why the board could not read those of a project, until it can. */
  projectErrors: Record<string, ErrorPayload>;
  /** The issue whose statuses are open to choose from. */
  choosing: string | null;
  /**
   * The card that stands in another column of the board, with the question
   * whether it is to have that status, until it is known what becomes of it.
   */
  asked: (TakenCard & { to: JiraStatus }) | null;
  /**
   * The change that is on its way to Jira, by `moveId`: one at a time, of all
   * accounts. It goes on without the view.
   */
  moving: string | null;
  /** By `moveId`, as they can outlive the view and the account. */
  moves: Record<string, JiraMove>;
  /** The numbers of the requests whose answers still count. */
  pending: Partial<Record<Lane, number>>;
  /** Why something could not be read. What was read before is still here. */
  error: ErrorPayload | null;
  /** Why nothing can be read. */
  checkError: ErrorPayload | null;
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
  /**
   * Opens the statuses of an issue, or closes them. What the user was told there
   * about a change is forgotten then.
   */
  chooseStatus(key: string | null): void;
  /** Those that the issue can be given. Fails with the reason. */
  statuses(key: string): Promise<JiraStatus[]>;
  /** Again those for the columns of the board that could not be read. */
  readStatusesAgain(): Promise<void>;
  /**
   * Puts a card of the list into the column of this status and asks. That changes
   * nothing in Jira. Does nothing when the card cannot have it.
   */
  putCard(key: string, to: JiraStatus): void;
  /** Puts it back, unless its change is on its way by now. */
  putBack(): void;
  /**
   * Changes the status of the issue that is before the user, in Jira: of the one
   * that is open and read, or of the card that asks for exactly this. Only what
   * they press to confirm that may call it. Does nothing while another change
   * goes on, or while it is not known what came of the last one.
   */
  move(key: string, status: string): Promise<void>;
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

/** The change of an issue that the connected account has confirmed. */
export const moveOf = (
  { context, moves }: Pick<JiraState, "context" | "moves">,
  key: string,
): JiraMove | undefined =>
  context ? moves[moveId({ ...context, key })] : undefined;

/** The change of the card that asks is on its way. */
export const isAskedSent = (
  state: Pick<JiraState, "context" | "moves" | "asked">,
): boolean =>
  state.asked !== null &&
  moveOf(state, state.asked.key)?.state === "sending";

/** Whether the card of an issue can be put into another column now. */
export const canCarry = (
  state: Pick<
    JiraState,
    "context" | "error" | "moving" | "moves" | "projectStatuses"
  >,
  key: string,
): boolean => {
  const before = moveOf(state, key);
  return (
    state.context !== null &&
    neededStep(state.error) === null &&
    state.moving === null &&
    (!before || isTold(before)) &&
    state.projectStatuses[projectOf(key)] !== undefined
  );
};

const rowsInTab = ({ tab, pages }: Pick<JiraState, "tab" | "pages">) =>
  pages[tab]?.value.rows ?? [];

/**
 * Whether a card is still before the user as it was when they took it up. If not,
 * it is carried no further, and a question about it goes: the answer would be to
 * something else than what they see.
 */
export function isAsTaken(
  state: Pick<JiraState, "error" | "tab" | "pages" | "query">,
  { key, from }: TakenCard,
): boolean {
  const rows = findIssues(rowsInTab(state), state.query);
  const row = rows.find((one) => one.key === key);
  return neededStep(state.error) === null && row?.status.name === from;
}

/** What the second tab is about, as far as it is known. */
export const teamScope = ({ pages }: Pick<JiraState, "pages">) =>
  pages.team?.value.scope ?? "unknown";

/** All that belongs to one account, and goes when another one is connected. */
const NOTHING_READ = {
  pages: {},
  detail: null,
  drafts: {},
  projectStatuses: {},
  projectErrors: {},
  choosing: null,
  asked: null,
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
  moving: null,
  moves: {},
  pending: {},
  error: null,
  checkError: null,
  detailError: null,
  elsewhere: null,
} satisfies Partial<JiraState>;

/** It has issues, so it has statuses, too. */
const NO_STATUSES: ErrorPayload = {
  code: "JIRA_NO_STATUSES",
  message: "Jira has told no statuses of the project",
  recoverable: true,
};

const NOT_CONNECTED: ErrorPayload = {
  code: "JIRA_CONTEXT",
  message: "it is not known whose Jira it is",
  recoverable: true,
};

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
/** For a request, higher than those of all others, wherever they come from. */
export function nextJiraNumber(): number {
  // Also higher than those from before the page was loaded again.
  lastNumber = Math.max(lastNumber + 1, Date.now());
  return lastNumber;
}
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
/** Lists that do not have a change of an issue yet. */
const outdated = new Set<JiraTab>();
/**
 * What issues of this account have had since a change, by key. The search of Jira
 * is behind the issues themselves for a while, and would take it back.
 */
const changed = new Map<string, { status: JiraStatus; at: number }>();
/** The statuses that are being read. */
let asking: {
  project: string;
  number: number;
  answer: Promise<JiraStatus[]>;
} | null = null;
/** The highest number that nobody waits for and that Rust may still work on. */
let leftOver = 0;

function without<T>(
  entries: Partial<Record<Lane, T>>,
  lane: Lane,
): Partial<Record<Lane, T>> {
  const { [lane]: _gone, ...others } = entries;
  return others;
}

/**
 * The same page if there is nothing to add. Not for long: after that, another
 * status is what somebody else has given it.
 */
function withChanges(page: JiraPage): JiraPage {
  const rows = page.rows.map((row) => {
    const change = changed.get(row.key);
    const isBehind =
      change !== undefined &&
      Date.now() - change.at <= MAX_AGE_MS &&
      change.status.name !== row.status.name;
    return isBehind ? { ...row, status: change.status } : row;
  });
  const isSame = rows.every((row, index) => row === page.rows[index]);
  return isSame ? page : { ...page, rows };
}

/**
 * Whether an issue is missing that was just changed. One that is done can be gone
 * for good.
 */
function lacksChanged({ rows }: JiraPage): boolean {
  const isIn = (key: string) => rows.some((row) => row.key === key);
  return [...changed].some(
    ([key, { status, at }]) =>
      status.category !== "done" && Date.now() - at <= MAX_AGE_MS && !isIn(key),
  );
}

const shownFailures = () => ({
  error: failures.check ?? failures.list ?? failures.detail ?? null,
  checkError: failures.check ?? null,
  detailError: failures.detail ?? null,
});

export function payloadOf(error: unknown): ErrorPayload {
  return errorCode(error)
    ? (error as ErrorPayload)
    : { code: "UNKNOWN", message: errorMessage(error), recoverable: true };
}

/** None of them says that Jira has changed nothing. */
const isUnclear = ({ code }: ErrorPayload): boolean =>
  ["JIRA_UNCONFIRMED", "JIRA_PROCESS", "UNKNOWN"].includes(code);

/** Why it has another status than it was to get, once the issue says so itself. */
function refusalIn(error: ErrorPayload | null): ErrorPayload | null {
  if (!error || !isUnclear(error)) return error;
  // Rust could not read the issue, or the view was closed.
  const isRefused = sentenceOfJira(error) !== null;
  return isRefused ? { ...error, code: "JIRA_REFUSED" } : null;
}

/** What the user has read beside the question, or was told elsewhere. */
const isTold = ({ state, found }: JiraMove): boolean =>
  state === "refused" || found !== null;

function cancel(through: number): void {
  api
    .cancel(through)
    .catch((error) => console.warn("could not end the Jira requests", error));
}

/** So that their keys are found in the terminals without asking Jira. */
function noteProjects(site: string, rows: JiraRow[]): void {
  useSettingsStore
    .getState()
    .noteJiraProjects(
      site,
      rows.map(({ key }) => projectOf(key)),
    )
    .catch((error) => console.warn("could not save the Jira projects", error));
}

export const useJiraStore = create<JiraState>((set, get) => {
  const begin = (lane: Lane): number => {
    const number = nextJiraNumber();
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

  /** After whatever was learned. */
  const lookAfterAsked = () => {
    const { asked, error } = get();
    if (!asked || isAskedSent(get()) || isAsTaken(get(), asked)) return;
    set({ asked: null });
    // The page says so itself.
    if (neededStep(error)) return;
    const { key, from, to } = asked;
    const now = rowsInTab(get()).find((row) => row.key === key)?.status.name;
    if (now === to.name) sayMoved(key, now);
    else if (now === undefined) sayQuestionGone(key, "unlisted");
    else if (now === from) sayQuestionGone(key, "unmatched");
    else sayQuestionGone(key, { status: now });
  };

  const finish = (lane: Lane, result: Partial<JiraState> = {}) => {
    set(({ pending }) => ({
      ...result,
      pending: without(pending, lane),
      ...shownFailures(),
    }));
    endLeftOver();
    lookAfterAsked();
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
      get().chooseStatus(null);
      abandon("detail");
      // Not that it has failed: the issue can be chosen again.
      failures = without(failures, "detail");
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
      abandon("list", "detail", "moved", "statuses");
      failures = {};
      toReadAgain.clear();
      changed.clear();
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
    look?: (answer: T) => void,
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
    if (!counts(lane, number)) return;
    succeed(lane, show({ value, at: Date.now() }));
    look?.(value);
  };

  const isDue = (lane: "list" | "detail", known?: Cached<unknown> | null) =>
    get().pending[lane] === undefined &&
    (!known || toReadAgain.has(lane) || Date.now() - known.at > MAX_AGE_MS);

  const askStatuses = async (
    key: string,
    number: number,
    isSecond: boolean,
  ): Promise<JiraStatus[]> => {
    const { context } = get();
    if (!context) throw NOT_CONNECTED;
    const project = projectOf(key);
    const noteError = (error: ErrorPayload) =>
      set(({ projectErrors }) => ({
        projectErrors: { ...projectErrors, [project]: error },
      }));
    try {
      const statuses = await api.statuses(context, key, number);
      if (!counts("statuses", number)) return statuses;
      if (statuses.length === 0) {
        succeed("statuses");
        noteError(NO_STATUSES);
        return statuses;
      }
      const { projectStatuses, projectErrors } = get();
      const { [project]: _error, ...errors } = projectErrors;
      succeed("statuses", {
        projectStatuses: { ...projectStatuses, [project]: statuses },
        projectErrors: errors,
      });
      return statuses;
    } catch (error) {
      if (counts("statuses", number)) {
        const failure = payloadOf(error);
        fail("statuses", failure);
        // It is looked up first whose Jira it is.
        const isLater = failure.code === "JIRA_CONTEXT" && !isSecond;
        if (isLater) lookAgain(failure);
        else if (failure.code !== "JIRA_CANCELLED" && !neededStep(failure)) {
          noteError(failure);
        }
      }
      throw error;
    }
  };

  /** Rust reads one project at a time, and a newer request ends the older one. */
  const readStatuses = (
    key: string,
    isSecond = false,
  ): Promise<JiraStatus[]> => {
    if (!isOpen || !get().context) return Promise.reject(NOT_CONNECTED);
    const project = projectOf(key);
    const known = get().projectStatuses[project];
    if (known) return Promise.resolve(known);
    if (asking?.project === project && counts("statuses", asking.number)) {
      return asking.answer;
    }
    const number = begin("statuses");
    const answer = askStatuses(key, number, isSecond);
    asking = { project, number, answer };
    return answer;
  };

  /**
   * What the board has columns for beside those of its issues, one project after
   * the other. Nothing waits for it, as that can take long. What has failed is
   * tried again when the user asks for it, or with a new look at all else.
   */
  const readColumns = async (
    again: boolean,
    isSecond = false,
  ): Promise<void> => {
    const tried = new Set<string>();
    for (;;) {
      const { board, pending, projectStatuses, projectErrors } = get();
      if (!isOpen || !isCertain || !board) return;
      // Whoever reads them goes on here afterwards.
      if (pending.statuses !== undefined) return;
      const rows = rowsInTab(get());
      const project = projectsToRead(rows).find(
        (one) =>
          !projectStatuses[one] &&
          !tried.has(one) &&
          (again || !projectErrors[one]),
      );
      const row = rows.find(({ key }) => projectOf(key) === project);
      if (!project || !row) return;
      tried.add(project);
      try {
        await readStatuses(row.key, isSecond);
      } catch (error) {
        // It is looked up first whose Jira it is, and then this goes on.
        if (errorCode(error) === "JIRA_CONTEXT" && !isSecond) return;
      }
    }
  };

  const readRows = async (force: boolean, isSecond: boolean): Promise<void> => {
    const { context, tab, pages } = get();
    const isOutdated = outdated.has(tab);
    // A change can come while it is read, so this counts for what is there now.
    const isWanted =
      force || isDue("list", isOutdated ? undefined : pages[tab]);
    if (!context || !isWanted) return;
    await read(
      "list",
      isSecond,
      (number) => api.list(context, tab, force, number),
      ({ value, at }) => {
        const page = { value: withChanges(value), at };
        if (page.value !== value || lacksChanged(value)) outdated.add(tab);
        else if (isOutdated) outdated.delete(tab);
        return { pages: { ...get().pages, [tab]: page } };
      },
      ({ rows }) => noteProjects(context.site, rows),
    );
  };

  /** Its board, too, if that is shown. */
  const readPage = async (force = false, isSecond = false): Promise<void> => {
    await readRows(force, isSecond);
    void readColumns(true, isSecond);
  };

  const setMove = (move: JiraMove) =>
    set(({ moves }) => ({ moves: { ...moves, [moveId(move)]: move } }));

  const removeMove = (move: JiraMove) =>
    set(({ moves }) => {
      const { [moveId(move)]: _known, ...others } = moves;
      return { moves: others };
    });

  /** The user knows what came of it. */
  const forgetMove = (move: JiraMove) => {
    removeMove(move);
    takeBackUnknown(moveId(move));
  };

  /** What the issue itself has said is shown wherever it stands. */
  const showStatus = (key: string, status: JiraStatus, at = Date.now()) => {
    changed.set(key, { status, at });
    set(({ pages, detail }) => ({
      // Only of the tabs that were read.
      pages: Object.fromEntries(
        Object.entries(pages).map(([tab, { value, at: readAt }]) => [
          tab,
          { value: withChanges(value), at: readAt },
        ]),
      ),
      detail:
        detail?.value.key === key
          ? { ...detail, value: { ...detail.value, status } }
          : detail,
    }));
    lookAfterAsked();
  };

  /** Whether the user sees another status of it, here or there. */
  const isShownOtherwise = (key: string, { name }: JiraStatus): boolean => {
    const { pages, detail } = get();
    const lists = Object.values(pages).flatMap(({ value }) => value.rows);
    return [...lists, ...(detail ? [detail.value] : [])].some(
      (issue) => issue.key === key && issue.status.name !== name,
    );
  };

  const isOfAccount = ({ account }: JiraMove) =>
    get().context?.account === account;

  /** Beside the question, if that is still open for it. */
  const isBeforeUser = (move: JiraMove) =>
    get().choosing === move.key && isOfAccount(move);

  const announceUnknown = (move: JiraMove) =>
    sayUnknown(moveId(move), move.key, issueId(move), move.error);

  const succeedMove = (move: JiraMove, status: JiraStatus) => {
    showStatus(move.key, status);
    if (isBeforeUser(move)) set({ choosing: null });
    forgetMove(move);
    sayMoved(move.key, status.name);
  };

  /**
   * What the issue itself says about a change that nobody knows the end of, asked
   * with the account of that. `move` is from before it was asked: it says nothing
   * about a later one.
   */
  const judge = (move: JiraMove | undefined, { status }: JiraIssue) => {
    if (!move || get().moves[moveId(move)] !== move) return;
    if (move.state !== "sent" && move.state !== "unknown") return;
    if (status.name === move.to) {
      succeedMove(move, status);
      return;
    }
    if (isShownOtherwise(move.key, status)) showStatus(move.key, status);
    const refusal = refusalIn(move.error);
    if (isBeforeUser(move)) {
      setMove(
        refusal
          ? { ...move, state: "refused", error: refusal }
          : { ...move, state: "unknown", found: status.name },
      );
      return;
    }
    if (move.state === "unknown") {
      forgetMove(move);
      return;
    }
    if (refusal) {
      forgetMove(move);
      sayNotMoved(move.key, refusal);
      return;
    }
    // Not `forgetMove`, which would take the news back.
    removeMove(move);
    if (!move.isAnnounced) announceUnknown(move);
  };

  const readDetail = async (force = false, isSecond = false): Promise<void> => {
    const { context, selected, detail } = get();
    if (!context || !selected) return;
    const move = moveOf(get(), selected);
    const known = move?.state === "sent" ? undefined : detail;
    if (!(force || isDue("detail", known))) return;
    await read(
      "detail",
      isSecond,
      (number) => api.issue(context, selected, number),
      (issue) => ({ detail: issue }),
      (issue) => {
        judge(move, issue);
        const { key, status } = issue;
        const change = changed.get(key);
        // While the user is asked, it counts from now on, whatever was known.
        if (get().asked?.key === key) {
          if (isShownOtherwise(key, status)) showStatus(key, status);
          return;
        }
        // Somebody else has changed it once more.
        if (change && change.status.name !== status.name) {
          showStatus(key, status, change.at);
        }
      },
    );
  };

  /**
   * Other issues that were changed while the view was closed. After the one that
   * the user looks at: Rust reads one at a time, and that one would end this. One
   * that cannot be read is tried again whenever something else is read.
   */
  const readMoved = async (): Promise<void> => {
    for (const move of Object.values(get().moves)) {
      const { context, selected, pending } = get();
      const isBusy =
        pending.detail !== undefined || pending.moved !== undefined;
      if (!isOpen || !isCertain || !context || isBusy) return;
      const isOther = isOfAccount(move) && move.key !== selected;
      if (move.state !== "sent" || !isOther) continue;
      const number = begin("moved");
      let issue: JiraIssue;
      try {
        issue = await api.issue(context, move.key, number);
      } catch (error) {
        if (!counts("moved", number)) return;
        fail("moved", error);
        // Then nobody was there to answer, or it is not for this account.
        const isLater = ["JIRA_CANCELLED", "JIRA_CONTEXT"].includes(
          payloadOf(error).code,
        );
        if (!isLater && !move.isAnnounced) {
          setMove({ ...move, isAnnounced: true });
          announceUnknown(move);
        }
        continue;
      }
      if (!counts("moved", number)) return;
      succeed("moved");
      judge(move, issue);
    }
  };

  const readIssues = async (force = false, isSecond = false) => {
    await readDetail(force, isSecond);
    await readMoved();
  };

  const readBoth = async (force: boolean, isSecond = false): Promise<void> => {
    await Promise.all([
      readPage(force, isSecond),
      readIssues(force, isSecond),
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

  /** Rust has refused the account that is known here. */
  const lookAgain = (error: unknown) => {
    if (errorCode(error) !== "JIRA_CONTEXT" || !isOpen) return;
    isCertain = false;
    void connect({ force: true, isSecond: true });
  };

  const isSelected = ({ site, key }: JiraTarget) =>
    get().context?.site === site && get().selected === key;

  /** What was asked before can still have the old status. */
  const endOlderDetail = (target: JiraTarget): boolean => {
    const isAsked = isSelected(target) && get().pending.detail !== undefined;
    if (isAsked) {
      abandon("detail");
      toReadAgain.add("detail");
    }
    return isAsked;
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
      get().chooseStatus(null);
      set({ pending: {}, elsewhere: null, giving: null, asked: null });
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
      if (key) await turnTo(readIssues);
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

    chooseStatus: (key) => {
      Object.values(get().moves).filter(isTold).forEach(forgetMove);
      // One question at a time.
      if (key) get().putBack();
      set({ choosing: key });
    },

    statuses: async (key) => {
      try {
        return await readStatuses(key);
      } finally {
        // It can have ended what the board was reading.
        void readColumns(false);
      }
    },

    readStatusesAgain: () => turnTo(() => readColumns(true)),

    putCard: (key, to) => {
      const row = rowsInTab(get()).find((one) => one.key === key);
      const known = get().projectStatuses[projectOf(key)];
      if (!row || !canCarry(get(), key) || !takes(to, row, known)) return;
      get().chooseStatus(null);
      set({ asked: { key, from: row.status.name, to } });
      // Read after the list, the issue knows better.
      const { detail, pages, tab } = get();
      const isNewer =
        detail?.value.key === key && detail.at > (pages[tab]?.at ?? 0);
      if (isNewer && isShownOtherwise(key, detail.value.status)) {
        showStatus(key, detail.value.status);
      }
    },

    putBack: () => {
      if (get().asked && !isAskedSent(get())) set({ asked: null });
    },

    move: async (key, status) => {
      const { context, selected, detail, asked, moving } = get();
      const isRead = selected === key && detail?.value.key === key;
      const isAsked = asked?.key === key && asked.to.name === status;
      const isBefore = isRead || isAsked;
      if (!isOpen || !context || !isBefore || moving !== null) return;
      const before = moveOf(get(), key);
      if (before && !isTold(before)) return;

      const sending: JiraMove = {
        account: context.account,
        site: context.site,
        key,
        to: status,
        state: "sending",
        error: null,
        found: null,
        isAnnounced: false,
      };
      const number = begin("move");
      // Before anything is waited for, so that a second press finds it.
      set({ moving: moveId(sending) });
      setMove(sending);
      let found: JiraStatus | null = null;
      let error: ErrorPayload | null = null;
      try {
        found = await api.move(context, key, status, number);
      } catch (failure) {
        error = payloadOf(failure);
      }
      const isWatched = counts("move", number);
      // Whatever came of it, the card stands where the issue is.
      set((s) => ({
        moving: null,
        asked: s.asked?.key === key ? null : s.asked,
      }));
      if (isWatched) finish("move");

      if (!isOfAccount(sending)) {
        // That is not for this one. It is looked at when the other one is back.
        setMove({ ...sending, state: "sent", error });
        return;
      }

      if (error && !isUnclear(error)) {
        const isAnotherAccount = error.code === "JIRA_CONTEXT";
        const present = statusInJira(error);
        // Somebody else has changed it since it was read here.
        const isNews = present !== null && isShownOtherwise(key, present);
        const isToRead = present !== null && endOlderDetail(sending);
        // Another account takes the question away.
        if (isBeforeUser(sending) && !isAnotherAccount) {
          setMove({ ...sending, state: "refused", error });
        } else {
          forgetMove(sending);
          sayNotMoved(key, error, isNews ? present.name : null);
        }
        if (isNews) showStatus(key, present);
        if (isWatched && neededStep(error)) fail("move", error);
        if (isWatched) lookAgain(error);
        if (isToRead) await turnTo(readIssues);
        return;
      }

      outdated.add("assigned").add("team");
      // What it had before says nothing any more.
      changed.delete(key);
      if (isWatched && !found) {
        const move: JiraMove = { ...sending, state: "unknown", error };
        setMove(move);
        if (!isBeforeUser(move)) announceUnknown(move);
        // One from before says nothing about this. It is read again all the same.
        failures = without(failures, "detail");
        set(shownFailures());
        return;
      }
      abandon("list");
      endOlderDetail(sending);
      if (isWatched && found) {
        succeedMove(sending, found);
      } else {
        // Jira is asked nothing until the view is open, and then this first.
        setMove({ ...sending, state: "sent", error });
      }
      await turnTo(() => readBoth(false));
    },

    changeTab: async (tab) => {
      if (tab === get().tab) return;
      abandon("list");
      failures = without(failures, "list");
      toReadAgain.delete("list");
      get().putBack();
      set({ tab, ...shownFailures() });
      await turnTo(async () => {
        await readRows(false, false);
        void readColumns(false);
      });
    },

    setQuery: (query) => {
      get().putBack();
      set({ query });
    },

    setBoard: (board) => {
      if (board === get().board) return;
      get().putBack();
      set({ board });
      if (board) void turnTo(() => readColumns(true));
    },
  };
});

export function resetJiraStoreForTests(): void {
  api = tauriJiraApi;
  isOpen = false;
  isCertain = false;
  wish = NO_WISH;
  failures = {};
  toReadAgain.clear();
  outdated.clear();
  changed.clear();
  asking = null;
  leftOver = 0;
  useJiraStore.setState(INITIAL);
}
