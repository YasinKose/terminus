import { toast } from "sonner";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { JiraIssue, JiraRow, JiraStatus } from "@/lib/tauri/jira";
import {
  fakeJiraApi,
  jiraContext,
  jiraError,
  jiraIssue,
  jiraRow,
  STATUSES,
  teamPage,
} from "@/test/jiraApi";
import {
  canCarry,
  moveId,
  resetJiraStoreForTests,
  setJiraApi,
  useJiraStore,
} from "./jiraStore";

const [OPEN, REVIEW, DONE] = STATUSES;
const TESTING: JiraStatus = { name: "Testing", category: "indeterminate" };

let api: ReturnType<typeof fakeJiraApi>;
const jira = () => useJiraStore.getState();

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}
const settle = () => vi.advanceTimersByTimeAsync(0);
const later = (ms: number) => vi.setSystemTime(Date.now() + ms);

/** What both tabs have, or each of them. */
const finds = (assigned: JiraRow[], team = assigned) =>
  api.list.mockImplementation(async (_context, tab) => ({
    ...teamPage(tab === "team" ? "sprint" : null),
    rows: tab === "team" ? team : assigned,
  }));
const rowsOf = (...keys: string[]) => keys.map((key) => jiraRow(key));
/** Of which issues, and so of which projects, the statuses were asked for. */
const asked = () => api.statuses.mock.calls.map(([, key]) => key);

beforeEach(() => {
  vi.useFakeTimers();
  resetJiraStoreForTests();
  api = fakeJiraApi();
  setJiraApi(api);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("the statuses for the columns", () => {
  it("reads no statuses while the list is shown", async () => {
    await jira().open();
    await jira().changeTab("team");
    await jira().refresh(true);
    await settle();
    expect(api.statuses).not.toHaveBeenCalled();

    jira().setBoard(true);
    await settle();
    expect(asked()).toEqual(["ABC-3"]);
    expect(jira().projectStatuses).toEqual({ ABC: STATUSES });

    jira().setBoard(false);
    finds(rowsOf("XYZ-1"));
    await jira().refresh(true);
    expect(asked()).toHaveLength(1);
  });

  it("are read for one project after the other, and for five at most", async () => {
    finds(rowsOf("A-1", "B-1", "A-2", "C-1", "D-1", "E-1", "F-1"));
    const first = deferred<JiraStatus[]>();
    api.statuses.mockReturnValueOnce(first.promise);
    await jira().open();
    jira().setBoard(true);
    await settle();
    expect(asked()).toEqual(["A-1"]);

    first.resolve([OPEN]);
    await settle();
    expect(asked()).toEqual(["A-1", "B-1", "C-1", "D-1", "E-1"]);
    expect(jira().projectStatuses.A).toEqual([OPEN]);
    expect(jira().pending).toEqual({});
  });

  it("are read once, also for the issues of the other tab", async () => {
    finds(rowsOf("A-1", "B-1"), rowsOf("B-2", "C-1"));
    jira().setBoard(true);
    await jira().open();
    await settle();
    expect(asked()).toEqual(["A-1", "B-1"]);
    await jira().changeTab("team");
    await settle();
    await jira().changeTab("assigned");
    await jira().refresh(true);
    await settle();
    expect(asked()).toEqual(["A-1", "B-1", "C-1"]);
  });

  it("are not waited for by who has asked for the list", async () => {
    api.statuses.mockReturnValueOnce(new Promise(() => undefined));
    jira().setBoard(true);
    await jira().open();
    expect(jira().pages.assigned).toBeDefined();
    expect(jira().pending.statuses).toBeDefined();
  });

  it("say of which project they could not be read, until that has worked", async () => {
    finds(rowsOf("A-1", "B-1", "C-1"));
    api.statuses.mockImplementation(async (_context, key) => {
      if (key === "B-1") throw jiraError("JIRA_TIMEOUT");
      return STATUSES;
    });
    jira().setBoard(true);
    await jira().open();
    await settle();
    expect(Object.keys(jira().projectStatuses)).toEqual(["A", "C"]);
    expect(jira().projectErrors).toMatchObject({ B: { code: "JIRA_TIMEOUT" } });
    // It is not the list that has failed.
    expect(jira().error).toBeNull();

    // Not again by itself.
    await jira().changeTab("team");
    await settle();
    expect(asked()).toHaveLength(3);

    await jira().readStatusesAgain();
    expect(asked().slice(3)).toEqual(["B-1"]);
    expect(jira().projectErrors).toHaveProperty("B");
    api.statuses.mockResolvedValue(STATUSES);
    await jira().refresh(false);
    await settle();
    expect(asked().slice(4)).toEqual(["B-1"]);
    expect(jira().projectErrors).toEqual({});
    expect(jira().projectStatuses.B).toEqual(STATUSES);
  });

  it("are not asked for a second time by the menu of an issue", async () => {
    const answer = deferred<JiraStatus[]>();
    api.statuses.mockReturnValueOnce(answer.promise);
    jira().setBoard(true);
    await jira().open();
    const menu = jira().statuses("ABC-2");
    await settle();
    expect(asked()).toEqual(["ABC-1"]);
    answer.resolve(STATUSES);
    await expect(menu).resolves.toEqual(STATUSES);
  });

  it("let the menu of another project go first, and go on after it", async () => {
    finds(rowsOf("A-1", "B-1"));
    const ended = deferred<JiraStatus[]>();
    const menu = deferred<JiraStatus[]>();
    api.statuses
      .mockReturnValueOnce(ended.promise)
      .mockReturnValueOnce(menu.promise);
    jira().setBoard(true);
    await jira().open();
    const chosen = jira().statuses("B-1");
    // Rust ends the older one.
    ended.reject(jiraError("JIRA_CANCELLED"));
    await settle();
    expect(asked()).toEqual(["A-1", "B-1"]);
    menu.resolve([DONE]);
    await expect(chosen).resolves.toEqual([DONE]);
    await settle();
    expect(asked()).toEqual(["A-1", "B-1", "A-1"]);
    expect(jira().projectStatuses).toEqual({ A: STATUSES, B: [DONE] });
    expect(jira().projectErrors).toEqual({});
  });

  it("wait until it is known whose Jira it is", async () => {
    jira().setBoard(true);
    await jira().open();
    await settle();
    jira().close();
    useJiraStore.setState({ projectStatuses: {} });
    api.statuses.mockClear();
    const check = deferred<ReturnType<typeof jiraContext>>();
    api.check.mockReturnValueOnce(check.promise);
    void jira().open();
    await settle();
    expect(api.statuses).not.toHaveBeenCalled();
    check.resolve(jiraContext());
    await settle();
    expect(asked()).toEqual(["ABC-1"]);
  });

  it("are not those of the account before", async () => {
    const late = deferred<JiraStatus[]>();
    jira().setBoard(true);
    await jira().open();
    await settle();
    expect(jira().projectStatuses).toEqual({ ABC: STATUSES });
    finds(rowsOf("ABC-1", "XYZ-1"));
    api.statuses.mockReturnValueOnce(late.promise);
    await jira().refresh(true);
    api.check.mockResolvedValue(jiraContext(2));
    finds(rowsOf("DEF-1"));
    await jira().refresh(true);
    late.resolve([TESTING]);
    await settle();
    expect(jira().projectStatuses).toEqual({ DEF: STATUSES });
  });

  it("fail for the account that has asked for them, however late", async () => {
    const late = deferred<JiraStatus[]>();
    api.statuses.mockReturnValueOnce(late.promise);
    jira().setBoard(true);
    await jira().open();
    api.check.mockResolvedValue(jiraContext(2));
    await jira().refresh(true);
    await settle();
    late.reject(jiraError("JIRA_NETWORK"));
    await settle();
    expect(jira().projectStatuses).toEqual({ ABC: STATUSES });
    expect(jira().projectErrors).toEqual({});
  });

  it("are not read when there are none, and are asked for again", async () => {
    api.statuses.mockResolvedValueOnce([]);
    jira().setBoard(true);
    await jira().open();
    await settle();
    expect(jira().projectStatuses).toEqual({});
    expect(jira().projectErrors).toHaveProperty("ABC");
    expect(canCarry(jira(), "ABC-1")).toBe(false);
    await jira().readStatusesAgain();
    expect(asked()).toHaveLength(2);
    expect(jira().projectErrors).toEqual({});
    expect(canCarry(jira(), "ABC-1")).toBe(true);
  });

  it("are asked for by the board also when the menu has failed", async () => {
    await jira().open();
    api.statuses.mockRejectedValueOnce(jiraError("JIRA_NETWORK"));
    await expect(jira().statuses("ABC-1")).rejects.toBeDefined();
    jira().setBoard(true);
    await settle();
    expect(asked()).toHaveLength(2);
    expect(jira().projectStatuses).toEqual({ ABC: STATUSES });
    expect(jira().projectErrors).toEqual({});
  });

  it("are there at once for the menu, and nothing ends for that", async () => {
    finds(rowsOf("A-1", "B-1"));
    const second = deferred<JiraStatus[]>();
    api.statuses
      .mockResolvedValueOnce(STATUSES)
      .mockReturnValueOnce(second.promise);
    jira().setBoard(true);
    await jira().open();
    await settle();
    const { pending } = jira();
    await expect(jira().statuses("A-1")).resolves.toEqual(STATUSES);
    await settle();
    expect(asked()).toEqual(["A-1", "B-1"]);
    expect(jira().pending).toEqual(pending);
    second.resolve([DONE]);
    await settle();
    expect(jira().projectStatuses.B).toEqual([DONE]);
    expect(asked()).toHaveLength(2);
  });

  it("wait while the menu of an issue reads", async () => {
    finds(rowsOf("A-1", "B-1"));
    const menu = deferred<JiraStatus[]>();
    await jira().open();
    api.statuses.mockReturnValueOnce(menu.promise);
    const chosen = jira().statuses("B-1");
    jira().setBoard(true);
    await jira().refresh(true);
    await settle();
    // Another request would end that one.
    expect(asked()).toEqual(["B-1"]);
    menu.resolve([DONE]);
    await chosen;
    await settle();
    expect(asked()).toEqual(["B-1", "A-1"]);
  });

  it("are not asked for without end when Rust refuses the account", async () => {
    api.statuses.mockRejectedValue(jiraError("JIRA_CONTEXT"));
    jira().setBoard(true);
    await jira().open();
    await settle();
    expect(api.check).toHaveBeenCalledTimes(2);
    expect(asked()).toHaveLength(2);
    expect(jira().projectErrors).toHaveProperty("ABC");
  });

  it("end with the connection, which says so itself", async () => {
    finds(rowsOf("A-1", "B-1"));
    api.statuses.mockRejectedValueOnce(jiraError("JIRA_AUTH"));
    jira().setBoard(true);
    await jira().open();
    await settle();
    expect(asked()).toHaveLength(1);
    expect(jira().error?.code).toBe("JIRA_AUTH");
    expect(jira().projectErrors).toEqual({});
  });
});

describe("a card that was put into another column", () => {
  const ID = moveId({ ...jiraContext(), key: "ABC-1" });
  const UNKNOWN = jiraError("JIRA_UNCONFIRMED");
  const statusOf = (key: string) =>
    jira().pages.assigned?.value.rows.find((row) => row.key === key)?.status
      .name;
  const isAsked = () => jira().asked?.key ?? null;
  /** As Rust refuses a change of an issue that has this status. */
  const refusal = (status: JiraStatus | null) => ({
    ...jiraError("JIRA_REFUSED"),
    details: { sentence: "Not so.", status },
  });
  const news = () =>
    (["success", "info", "warning", "error"] as const).flatMap((kind) =>
      vi.mocked(toast[kind]).mock.calls.map(([title]) => `${kind}: ${title}`),
    );
  /** The user has put it there, and confirms it. */
  const send = (key = "ABC-1") => {
    const answer = deferred<JiraStatus>();
    api.move.mockReturnValueOnce(answer.promise);
    jira().putCard(key, REVIEW);
    return { ...answer, sent: jira().move(key, REVIEW.name) };
  };

  beforeEach(async () => {
    for (const kind of ["success", "info", "warning", "error"] as const) {
      vi.spyOn(toast, kind);
    }
    jira().setBoard(true);
    await jira().open();
    await settle();
  });

  it("dropping sends nothing", async () => {
    jira().putCard("ABC-1", REVIEW);
    await settle();
    expect(jira().asked).toEqual({
      key: "ABC-1",
      from: "Open",
      to: REVIEW,
    });
    expect(statusOf("ABC-1")).toBe("Open");
    jira().putBack();
    expect(jira().asked).toBeNull();
    expect(api.move).not.toHaveBeenCalled();
  });

  it("is sent only as it was asked, and once", async () => {
    jira().putCard("ABC-1", REVIEW);
    await jira().move("ABC-2", REVIEW.name);
    await jira().move("ABC-1", DONE.name);
    expect(api.move).not.toHaveBeenCalled();
    jira().putBack();
    await jira().move("ABC-1", REVIEW.name);
    expect(api.move).not.toHaveBeenCalled();

    const { resolve, sent } = send();
    void jira().move("ABC-1", REVIEW.name);
    jira().putCard("ABC-2", DONE);
    void jira().move("ABC-2", DONE.name);
    expect(jira().asked).toEqual({
      key: "ABC-1",
      from: "Open",
      to: REVIEW,
    });
    expect(jira().moving).toBe(ID);
    expect(api.move).toHaveBeenCalledExactlyOnceWith(
      jiraContext(),
      "ABC-1",
      "In Review",
      expect.any(Number),
    );
    resolve(REVIEW);
    await sent;
    expect(jira().asked).toBeNull();
    expect(statusOf("ABC-1")).toBe("In Review");
    expect(news()).toEqual(["success: ABC-1 is now In Review"]);
    void jira().move("ABC-1", REVIEW.name);
    expect(api.move).toHaveBeenCalledTimes(1);
  });

  it("a refusal puts it back, where the issue is by now", async () => {
    const same = send();
    same.reject(refusal(OPEN));
    await same.sent;
    expect(jira().asked).toBeNull();
    expect(statusOf("ABC-1")).toBe("Open");
    expect(news()).toEqual(["error: ABC-1 was not changed"]);
    expect(vi.mocked(toast.error).mock.calls[0][1]).toMatchObject({
      description: "Not so.",
    });

    // Somebody else has changed it since the list was read.
    const other = send();
    other.reject(refusal(TESTING));
    await other.sent;
    expect(statusOf("ABC-1")).toBe("Testing");
    expect(vi.mocked(toast.error).mock.calls[1][1]).toMatchObject({
      description: "Not so.\nThe status in Jira is now: Testing.",
    });
    expect(jira().moves).toEqual({});
  });

  it("is where the refusal has found it, whatever was asked before", async () => {
    const older = deferred<JiraIssue>();
    api.issue.mockReturnValueOnce(older.promise);
    const { reject, sent } = send();
    const opened = jira().select("ABC-1");
    api.issue.mockResolvedValue(jiraIssue("ABC-1", { status: TESTING }));
    reject(refusal(TESTING));
    await sent;
    older.resolve(jiraIssue("ABC-1", { status: OPEN }));
    await opened;
    await settle();
    expect(statusOf("ABC-1")).toBe("Testing");
    // Asked for once more, as that answer was not taken.
    expect(jira().detail?.value.status).toEqual(TESTING);
    expect(api.issue).toHaveBeenCalledTimes(2);
  });

  it("is where the issue says, once it is read after an unknown end", async () => {
    api.issue.mockImplementation(async (_context, key) =>
      jiraIssue(key, { status: TESTING }),
    );
    const open = send();
    open.reject(UNKNOWN);
    await open.sent;
    expect(statusOf("ABC-1")).toBe("Open");
    await jira().select("ABC-1");
    expect(jira().detail?.value.status).toEqual(TESTING);
    expect(statusOf("ABC-1")).toBe("Testing");

    // Also when nobody looks at it.
    const closed = send("ABC-2");
    jira().close();
    closed.reject(UNKNOWN);
    await closed.sent;
    await jira().open();
    await settle();
    expect(statusOf("ABC-2")).toBe("Testing");
  });

  it("goes back with a warning when nobody knows it, until it is read", async () => {
    const { reject, sent } = send();
    reject(UNKNOWN);
    await sent;
    expect(isAsked()).toBeNull();
    expect(statusOf("ABC-1")).toBe("Open");
    expect(news()).toEqual([
      expect.stringMatching(/^warning: ABC-1: it is not known/),
    ]);
    // Nothing is sent before that.
    expect(canCarry(jira(), "ABC-1")).toBe(false);
    expect(canCarry(jira(), "ABC-2")).toBe(true);
    jira().putCard("ABC-1", REVIEW);
    expect(isAsked()).toBeNull();

    await jira().select("ABC-1");
    expect(canCarry(jira(), "ABC-1")).toBe(true);
  });

  it("can not be put where its project has no such status", () => {
    jira().putCard("ABC-1", TESTING);
    // It is there already.
    jira().putCard("ABC-1", OPEN);
    jira().putCard("ABC-9", REVIEW);
    expect(isAsked()).toBeNull();
  });

  it("can not be carried without a connection", async () => {
    expect(canCarry(jira(), "ABC-1")).toBe(true);
    api.check.mockRejectedValueOnce(jiraError("JIRA_AUTH"));
    await jira().refresh(true);
    expect(canCarry(jira(), "ABC-1")).toBe(false);
    jira().putCard("ABC-1", REVIEW);
    expect(isAsked()).toBeNull();
  });

  it("can not be carried while another change is on its way", async () => {
    const { resolve, sent } = send();
    expect(canCarry(jira(), "ABC-1")).toBe(false);
    expect(canCarry(jira(), "ABC-2")).toBe(false);
    resolve(REVIEW);
    await sent;
    expect(canCarry(jira(), "ABC-2")).toBe(true);
  });

  it("can not be carried before the statuses of its project are known", async () => {
    finds(rowsOf("ABC-1", "XYZ-1"));
    api.statuses.mockRejectedValueOnce(jiraError("JIRA_NETWORK"));
    await jira().refresh(true);
    await settle();
    expect(canCarry(jira(), "ABC-1")).toBe(true);
    expect(canCarry(jira(), "XYZ-1")).toBe(false);
    await jira().readStatusesAgain();
    expect(canCarry(jira(), "XYZ-1")).toBe(true);
  });

  it("goes back when the user turns to something else", async () => {
    const turns: Record<string, () => unknown> = {
      tab: () => jira().changeTab("team").then(() => jira().changeTab("assigned")),
      cancel: () => jira().putBack(),
      // It does not find the card.
      search: () => jira().setQuery("nothing"),
      list: () => jira().setBoard(false),
      menu: () => jira().chooseStatus("ABC-2"),
      view: async () => {
        jira().close();
        await jira().open();
      },
      account: async () => {
        api.check.mockResolvedValue(jiraContext(2));
        await jira().refresh(true);
      },
    };
    for (const [what, turn] of Object.entries(turns)) {
      jira().setQuery("");
      jira().setBoard(true);
      jira().chooseStatus(null);
      await settle();
      jira().putCard("ABC-1", REVIEW);
      expect(isAsked(), what).toBe("ABC-1");
      await turn();
      expect(isAsked(), what).toBeNull();
      // They know why, also when something is read later.
      await jira().refresh(true);
      await settle();
      expect(news(), what).toEqual([]);
    }
    expect(api.move).not.toHaveBeenCalled();
  });

  it("stays while an issue is opened or closed beside it", async () => {
    jira().putCard("ABC-1", REVIEW);
    await jira().select("ABC-2");
    await jira().select(null);
    expect(isAsked()).toBe("ABC-1");
  });

  it("goes back when it is not any more as it was, which is told", async () => {
    // Nothing has failed.
    const NOT_CHANGED = "info: ABC-1 was not changed";
    const renamed = jiraRow("ABC-1", { title: "Another one" });
    for (const [rows, title, description] of [
      [
        [jiraRow("ABC-1", { status: DONE })],
        NOT_CHANGED,
        "The status in Jira is now: Done.",
      ],
      // Somebody else has done just that.
      [
        [jiraRow("ABC-1", { status: REVIEW })],
        "success: ABC-1 is now In Review",
      ],
      [
        rowsOf("ABC-2"),
        NOT_CHANGED,
        "This issue is no longer in the list.",
      ],
      // Nobody would see the question.
      [
        [renamed, ...rowsOf("ABC-2")],
        NOT_CHANGED,
        "This issue no longer matches the search.",
      ],
      // The status says more than that.
      [
        [{ ...renamed, status: DONE }],
        NOT_CHANGED,
        "The status in Jira is now: Done.",
      ],
    ] as [JiraRow[], string, string?][]) {
      for (const kind of ["success", "info"] as const) {
        vi.mocked(toast[kind]).mockClear();
      }
      finds(rowsOf("ABC-1"));
      await jira().refresh(true);
      jira().setQuery("title of");
      jira().putCard("ABC-1", REVIEW);
      await jira().refresh(true);
      expect(isAsked()).toBe("ABC-1");
      expect(news()).toEqual([]);
      finds(rows);
      await jira().refresh(true);
      expect(isAsked()).toBeNull();
      expect(news()).toEqual([title]);
      const [said] = vi.mocked(toast.info).mock.calls;
      expect(said?.[1]?.description).toBe(description);
    }
    expect(api.move).not.toHaveBeenCalled();
  });

  it("goes back when the issue itself has another status by now", async () => {
    jira().putCard("ABC-1", REVIEW);
    api.issue.mockResolvedValue(jiraIssue("ABC-1", { status: DONE }));
    // The user reads it first, before they say so.
    await jira().select("ABC-1");
    expect(isAsked()).toBeNull();
    expect(statusOf("ABC-1")).toBe("Done");
    expect(news()).toEqual(["info: ABC-1 was not changed"]);
  });

  it("goes by the open issue also long after its last change", async () => {
    // Either somebody else has changed it, or the list is behind once more.
    for (const [listed, to, status] of [
      [REVIEW, OPEN, DONE],
      [OPEN, DONE, REVIEW],
    ]) {
      vi.mocked(toast.info).mockClear();
      await jira().select(null);
      finds([jiraRow("ABC-1")]);
      later(120_001);
      await jira().refresh(true);
      const { resolve, sent } = send();
      resolve(REVIEW);
      await sent;
      later(120_001);
      finds([jiraRow("ABC-1", { status: listed })]);
      await jira().refresh(true);
      jira().putCard("ABC-1", to);
      expect(isAsked()).toBe("ABC-1");
      api.issue.mockResolvedValue(jiraIssue("ABC-1", { status }));
      await jira().select("ABC-1");
      expect(isAsked(), status.name).toBeNull();
      expect(statusOf("ABC-1")).toBe(status.name);
      expect(toast.info).toHaveBeenCalledExactlyOnceWith(
        "ABC-1 was not changed",
        { description: `The status in Jira is now: ${status.name}.` },
      );
    }
  });

  it("asks nothing when the issue was read after the list and knows better", async () => {
    later(1);
    api.issue.mockResolvedValue(jiraIssue("ABC-1", { status: DONE }));
    await jira().select("ABC-1");
    expect(statusOf("ABC-1")).toBe("Open");
    jira().putCard("ABC-1", REVIEW);
    expect(isAsked()).toBeNull();
    expect(statusOf("ABC-1")).toBe("Done");
    expect(vi.mocked(toast.info).mock.calls).toEqual([
      [
        "ABC-1 was not changed",
        { description: "The status in Jira is now: Done." },
      ],
    ]);
  });

  it("asks when the list was read after the issue", async () => {
    api.issue.mockResolvedValue(jiraIssue("ABC-1", { status: DONE }));
    await jira().select("ABC-1");
    await jira().select(null);
    later(1);
    await jira().refresh(true);
    jira().putCard("ABC-1", REVIEW);
    expect(isAsked()).toBe("ABC-1");
    expect(news()).toEqual([]);
  });

  it("goes back when the connection is lost, which says so itself", async () => {
    jira().putCard("ABC-1", REVIEW);
    // This says nothing against it.
    api.list.mockRejectedValueOnce(jiraError("JIRA_NETWORK"));
    await jira().refresh(true);
    expect(isAsked()).toBe("ABC-1");
    api.check.mockRejectedValueOnce(jiraError("JIRA_AUTH"));
    await jira().refresh(true);
    expect(isAsked()).toBeNull();
    expect(news()).toEqual([]);
  });

  it("stays there while it is sent, whatever else the user does", async () => {
    const { resolve, sent } = send();
    jira().putBack();
    jira().setQuery("abc");
    jira().chooseStatus("ABC-2");
    await jira().changeTab("team");
    finds(rowsOf("ABC-2"));
    await jira().refresh(true);
    expect(isAsked()).toBe("ABC-1");
    resolve(REVIEW);
    await sent;
    expect(isAsked()).toBeNull();
    expect(news()).toEqual(["success: ABC-1 is now In Review"]);
  });

  it("is told later when the view was closed meanwhile", async () => {
    const { reject, sent } = send();
    jira().close();
    expect(isAsked()).toBeNull();
    reject(UNKNOWN);
    await sent;
    expect(news()).toEqual([]);
    api.issue.mockImplementation(
      async (_context, key): Promise<JiraIssue> =>
        jiraIssue(key, { status: REVIEW }),
    );
    await jira().open();
    await settle();
    expect(news()).toEqual(["success: ABC-1 is now In Review"]);
    expect(statusOf("ABC-1")).toBe("In Review");
    expect(api.move).toHaveBeenCalledTimes(1);
  });

  it("goes by what was refused also from the menu", async () => {
    await jira().select("ABC-1");
    jira().chooseStatus("ABC-1");
    api.move.mockRejectedValueOnce(refusal(TESTING));
    await jira().move("ABC-1", REVIEW.name);
    expect(jira().moves[ID]).toMatchObject({ state: "refused" });
    expect(jira().detail?.value.status).toEqual(TESTING);
    expect(statusOf("ABC-1")).toBe("Testing");
    expect(news()).toEqual([]);
  });
});
