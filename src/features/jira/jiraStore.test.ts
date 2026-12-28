import { render } from "@testing-library/react";
import { createElement, StrictMode, useEffect } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { JiraContext, JiraIssue, JiraPage } from "@/lib/tauri/jira";
import {
  fakeJiraApi,
  jiraContext,
  jiraError,
  jiraIssue,
  jiraPage,
  jiraRow,
  OTHER_SITE,
  SITE,
  teamPage,
} from "@/test/jiraApi";
import {
  resetJiraStoreForTests,
  rowOf,
  setJiraApi,
  useJiraStore,
} from "./jiraStore";
import { NEW_DRAFT } from "./prompt";

let api: ReturnType<typeof fakeJiraApi>;
const jira = () => useJiraStore.getState();

/** An answer that comes, or fails, when the test says so. */
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

/** Lets everything that has been answered be worked off. */
const settle = () => vi.advanceTimersByTimeAsync(0);
const later = (ms: number) => vi.setSystemTime(Date.now() + ms);

/** The numbers of all requests, in the order in which they were made. */
const numbers = () =>
  [api.check, api.list, api.issue]
    .flatMap((ask) =>
      ask.mock.calls.map((args, index) => ({
        number: args.at(-1) as number,
        order: ask.mock.invocationCallOrder[index],
      })),
    )
    .sort((a, b) => a.order - b.order)
    .map(({ number }) => number);
const requests = () => numbers().length;

beforeEach(() => {
  vi.useFakeTimers();
  resetJiraStoreForTests();
  api = fakeJiraApi();
  setJiraApi(api);
});

afterEach(() => {
  vi.useRealTimers();
});

describe("opening", () => {
  it("checks every opening", async () => {
    const { check, list } = api;
    await jira().open();
    expect(jira().context).toEqual(jiraContext());
    expect(jira().pages.assigned?.value).toEqual(jiraPage("ABC-1", "ABC-2"));

    jira().close();
    await jira().open();

    expect(check).toHaveBeenCalledTimes(2);
    expect(list).toHaveBeenCalledTimes(1);
  });

  it.each([
    [119_999, 1],
    [120_000, 1],
    [120_001, 2],
  ])("after %i ms has read the list %i times", async (age, times) => {
    await jira().open();
    await jira().select("ABC-1");

    later(age);
    await jira().refresh(false);

    expect(api.check).toHaveBeenCalledTimes(2);
    expect(api.list).toHaveBeenCalledTimes(times);
    expect(api.issue).toHaveBeenCalledTimes(times);
  });

  it("reads nothing before it is certain whose Jira it is", async () => {
    const answer = deferred<JiraContext>();
    api.check.mockReturnValueOnce(answer.promise);
    void jira().open();
    void jira().select("ABC-2");
    void jira().changeTab("team");
    await settle();
    expect(requests()).toBe(1);

    answer.resolve(jiraContext());
    await settle();

    expect(api.list.mock.calls.map(([, tab]) => tab)).toEqual(["team"]);
  });

  it("is ready for a view that React mounts twice", async () => {
    const first = deferred<JiraContext>();
    api.check.mockReturnValueOnce(first.promise);
    function View() {
      useEffect(() => {
        void jira().open();
        return () => jira().close();
      }, []);
      return null;
    }
    const { unmount } = render(createElement(StrictMode, null, createElement(View)));
    first.resolve(jiraContext(7));
    await settle();

    expect(api.check).toHaveBeenCalledTimes(2);
    expect(api.list).toHaveBeenCalledTimes(1);
    expect(jira().context).toEqual(jiraContext());
    expect(jira().pages.assigned).toBeDefined();

    unmount();
    await jira().refresh(true);
    expect(requests()).toBe(3);
  });
});

describe("closing", () => {
  it("ends every request at once, and asks nothing afterwards", async () => {
    const answer = deferred<JiraContext>();
    api.check.mockReturnValueOnce(answer.promise);
    void jira().open();

    jira().close();

    expect(jira().pending).toEqual({});
    const lastIssued = numbers().at(-1);
    expect(api.cancel).toHaveBeenCalledTimes(1);
    expect(api.cancel).toHaveBeenCalledWith(lastIssued);

    answer.resolve(jiraContext());
    await settle();
    await jira().refresh(false);
    await jira().refresh(true);
    await jira().select("ABC-1");
    await jira().changeTab("team");
    expect(requests()).toBe(1);
    expect(jira().context).toBeNull();
  });

  it("does not show a list and an issue that arrive too late", async () => {
    await jira().open();
    const list = deferred<JiraPage>();
    const issue = deferred<JiraIssue>();
    api.list.mockReturnValueOnce(list.promise);
    api.issue.mockReturnValueOnce(issue.promise);
    void jira().refresh(true);
    await settle();
    void jira().select("ABC-1");
    expect(Object.keys(jira().pending)).toEqual(["list", "detail"]);
    const before = jira().pages.assigned;

    jira().close();
    expect(api.cancel).toHaveBeenLastCalledWith(numbers().at(-1));
    list.resolve(jiraPage("ABC-9"));
    issue.reject(jiraError("JIRA_NETWORK"));
    await settle();

    expect(jira().pages.assigned).toBe(before);
    expect(jira().detail).toBeNull();
    expect(jira().error).toBeNull();
  });

  it("does not mind when the requests cannot be ended", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    await jira().open();
    api.cancel.mockRejectedValueOnce(jiraError("JIRA_PROCESS"));

    jira().close();
    await settle();

    expect(jira().error).toBeNull();
    warn.mockRestore();
  });
});

describe("requests", () => {
  it("have rising numbers, which are known before they are sent", async () => {
    api.list.mockImplementation(async (_context, _tab, _force, number) => {
      expect(jira().pending.list).toBe(number);
      return jiraPage("ABC-1");
    });
    await jira().open();
    await jira().select("ABC-1");
    await jira().refresh(true);
    jira().close();
    await jira().open();

    const all = numbers();
    expect(all).toHaveLength(7);
    expect(all).toEqual([...new Set(all)].sort((a, b) => a - b));
  });

  it("ignores late answers", async () => {
    await jira().open();
    const first = deferred<JiraIssue>();
    api.issue.mockReturnValueOnce(first.promise);
    void jira().select("ABC-1");
    await jira().select("ABC-2");

    first.resolve(jiraIssue("ABC-1"));
    await settle();

    const state = jira();
    expect(state.detail?.value.key).toBe("ABC-2");
    expect(state.pending).toEqual({});
  });

  it("ignores late answers also for an issue that is selected again", async () => {
    await jira().open();
    const answers = [
      deferred<JiraIssue>(),
      deferred<JiraIssue>(),
      deferred<JiraIssue>(),
    ];
    for (const { promise } of answers) api.issue.mockReturnValueOnce(promise);
    void jira().select("ABC-1");
    void jira().select("ABC-2");
    void jira().select("ABC-1");

    answers[1].resolve(jiraIssue("ABC-2"));
    answers[0].resolve(jiraIssue("ABC-1", { title: "Old" }));
    await settle();
    expect(jira().detail).toBeNull();

    answers[2].resolve(jiraIssue("ABC-1", { title: "New" }));
    await settle();
    expect(jira().detail?.value.title).toBe("New");
    expect(jira().pending).toEqual({});
  });

  it("does not show a list under another tab", async () => {
    const assigned = deferred<JiraPage>();
    api.list.mockReturnValueOnce(assigned.promise);
    void jira().open();
    await settle();
    await jira().changeTab("team");

    assigned.resolve(jiraPage("ABC-1"));
    await settle();

    expect(jira().pages.assigned).toBeUndefined();
    expect(jira().pages.team?.value).toEqual(teamPage("sprint", "ABC-3"));
  });

  it("are not started again by a window that comes and goes", async () => {
    const check = deferred<JiraContext>();
    const list = deferred<JiraPage>();
    api.check.mockReturnValueOnce(check.promise);
    api.list.mockReturnValueOnce(list.promise);
    void jira().open();
    void jira().refresh(false);
    void jira().refresh(false);
    expect(api.check).toHaveBeenCalledTimes(1);

    check.resolve(jiraContext());
    await settle();
    await jira().refresh(false);
    list.resolve(jiraPage("ABC-1"));
    await settle();

    expect(api.check).toHaveBeenCalledTimes(2);
    expect(api.list).toHaveBeenCalledTimes(1);
    expect(jira().pages.assigned?.value).toEqual(jiraPage("ABC-1"));
  });

  it("end when nobody waits for them any more", async () => {
    await jira().open();
    api.issue.mockReturnValueOnce(deferred<JiraIssue>().promise);
    void jira().select("ABC-1");
    const issue = numbers().at(-1);

    await jira().select(null);

    expect(jira().pending).toEqual({});
    expect(api.cancel).toHaveBeenCalledWith(issue);
  });

  it("do not end an older one that still counts", async () => {
    const list = deferred<JiraPage>();
    api.list.mockReturnValueOnce(list.promise);
    void jira().open();
    await settle();
    api.issue.mockReturnValueOnce(deferred<JiraIssue>().promise);
    void jira().select("ABC-1");
    const issue = numbers().at(-1);
    await jira().select(null);
    expect(api.cancel).not.toHaveBeenCalled();

    list.resolve(jiraPage("ABC-1"));
    await settle();
    expect(jira().pages.assigned?.value).toEqual(jiraPage("ABC-1"));
    // Nothing needs the issue any more, and it would keep others waiting.
    expect(api.cancel).toHaveBeenCalledTimes(1);
    expect(api.cancel).toHaveBeenCalledWith(issue);
  });

  it("never show that they were cancelled", async () => {
    await jira().open();
    api.list.mockRejectedValueOnce(jiraError("JIRA_CANCELLED"));

    await jira().refresh(true);

    expect(jira().error).toBeNull();
    expect(jira().pending).toEqual({});
  });
});

describe("selecting", () => {
  it("reads an issue once while it is new", async () => {
    await jira().open();
    await jira().select("ABC-1");
    await jira().select("ABC-1");
    await jira().select(null);
    expect(jira().selected).toBeNull();
    await jira().select("ABC-1");

    expect(api.issue).toHaveBeenCalledTimes(1);
    expect(jira().detail?.value.key).toBe("ABC-1");
  });

  it("never shows one issue as another", async () => {
    await jira().open();
    await jira().select("ABC-1");
    api.issue.mockRejectedValueOnce(jiraError("JIRA_NETWORK"));

    await jira().select("ABC-2");

    expect(jira().selected).toBe("ABC-2");
    expect(jira().detail).toBeNull();
    expect(jira().error?.code).toBe("JIRA_NETWORK");
    expect(jira().detailError).toBe(jira().error);
    await jira().select(null);
    expect(jira().error).toBeNull();
    expect(jira().detailError).toBeNull();
  });

  it("does not read the list again", async () => {
    await jira().open();
    later(500_000);
    await jira().select("ABC-1");
    expect(api.list).toHaveBeenCalledTimes(1);
  });
});

describe("refreshing", () => {
  it("reads both again when the user asks for it", async () => {
    await jira().open();
    await jira().select("ABC-1");

    await jira().refresh(true);

    expect(api.check).toHaveBeenCalledTimes(2);
    expect(api.list).toHaveBeenCalledTimes(2);
    expect(api.issue).toHaveBeenCalledTimes(2);
  });

  it("tells Rust when the user asks, so that it looks for new projects", async () => {
    await jira().open();
    later(200_000);
    await jira().refresh(false);
    await jira().refresh(true);
    await jira().changeTab("team");
    // Also when the check that comes first fails.
    api.check.mockRejectedValueOnce(jiraError("JIRA_NETWORK"));
    await jira().refresh(true);
    await jira().refresh(false);

    expect(api.list.mock.calls.map(([, tab, force]) => [tab, force])).toEqual([
      ["assigned", false],
      ["assigned", false],
      ["assigned", true],
      ["team", false],
      ["team", true],
    ]);
  });

  it("keeps stale results", async () => {
    await jira().open();
    await jira().select("ABC-1");
    const previous = jira().pages.assigned?.value;
    const { detail } = jira();
    api.list.mockRejectedValueOnce(jiraError("JIRA_TIMEOUT"));
    api.issue.mockRejectedValueOnce(jiraError("JIRA_RESPONSE"));

    await jira().refresh(true);

    const state = jira();
    expect(state.pages.assigned?.value).toBe(previous);
    expect(state.detail).toBe(detail);
    expect(state.error).toEqual(jiraError("JIRA_TIMEOUT"));

    await jira().refresh(true);
    expect(jira().error).toBeNull();
  });

  it("does not take an issue that was read for a list that was", async () => {
    await jira().open();
    api.list.mockRejectedValueOnce(jiraError("JIRA_NETWORK"));
    await jira().refresh(true);

    await jira().select("ABC-1");

    expect(jira().detail?.value.key).toBe("ABC-1");
    expect(jira().error?.code).toBe("JIRA_NETWORK");
    expect(jira().detailError).toBeNull();
  });

  it("tries again what has failed, however new the older one is", async () => {
    await jira().open();
    api.list.mockRejectedValueOnce(jiraError("JIRA_NETWORK"));
    await jira().refresh(true);

    await jira().refresh(false);

    expect(api.list).toHaveBeenCalledTimes(3);
    expect(jira().error).toBeNull();
  });

  it.each(["JIRA_AUTH", "JIRA_MISSING"])(
    "tries again what was refused with %s, once the user is back",
    async (code) => {
      await jira().open();
      await jira().select("ABC-1");
      api.list.mockRejectedValueOnce(jiraError(code));
      api.issue.mockRejectedValueOnce(jiraError(code));
      await jira().refresh(true);
      jira().close();

      await jira().open();

      expect(jira().error).toBeNull();
      expect(api.list).toHaveBeenCalledTimes(3);
      expect(api.issue).toHaveBeenCalledTimes(3);
    },
  );

  it("shows a list that arrives after a check has failed", async () => {
    await jira().open();
    const list = deferred<JiraPage>();
    api.list.mockReturnValueOnce(list.promise);
    void jira().refresh(true);
    await settle();
    api.check.mockRejectedValueOnce(jiraError("JIRA_NETWORK"));
    await jira().refresh(false);
    expect(jira().error?.code).toBe("JIRA_NETWORK");

    list.resolve(jiraPage("ABC-9"));
    await settle();

    expect(jira().pages.assigned?.value).toEqual(jiraPage("ABC-9"));
    expect(jira().error?.code).toBe("JIRA_NETWORK");
    expect(jira().pending).toEqual({});
    expect(api.cancel).not.toHaveBeenCalled();
  });

  it("is forced also when the user asks while the connection is checked", async () => {
    await jira().open();
    jira().close();
    const answer = deferred<JiraContext>();
    api.check.mockReturnValueOnce(answer.promise);
    void jira().open();
    void jira().refresh(true);

    answer.resolve(jiraContext());
    await settle();

    expect(api.check).toHaveBeenCalledTimes(2);
    expect(api.list).toHaveBeenCalledTimes(2);
  });

  it("gives a reason also for an error of another kind", async () => {
    api.check.mockRejectedValueOnce("Command jira_check not found");
    await jira().open();
    expect(jira().error?.message).toBe("Unexpected application error");
  });
});

describe("without a connection", () => {
  it.each(["JIRA_AUTH", "JIRA_MISSING"])(
    "%s keeps what was read and asks nothing more",
    async (code) => {
      await jira().open();
      const previous = jira().pages.assigned;
      api.list.mockRejectedValueOnce(jiraError(code));
      await jira().refresh(true);
      expect(jira().error?.code).toBe(code);
      expect(jira().pages.assigned).toBe(previous);
      const before = requests();

      await jira().select("ABC-1");
      await jira().changeTab("team");
      expect(requests()).toBe(before);
      expect(jira().selected).toBe("ABC-1");
      expect(jira().tab).toBe("team");

      // The user has logged in meanwhile.
      await jira().refresh(true);
      expect(api.check).toHaveBeenCalledTimes(3);
      expect(jira().error).toBeNull();
      expect(jira().detail?.value.key).toBe("ABC-1");
      expect(jira().pages.team).toBeDefined();
    },
  );

  it("shows what is missing until the next check knows better", async () => {
    api.check.mockRejectedValueOnce(jiraError("JIRA_MISSING"));
    await jira().open();
    expect(jira().error?.code).toBe("JIRA_MISSING");
    expect(api.list).not.toHaveBeenCalled();
    jira().close();

    const answer = deferred<JiraContext>();
    api.check.mockReturnValueOnce(answer.promise);
    void jira().open();
    expect(jira().error?.code).toBe("JIRA_MISSING");
    answer.reject(jiraError("JIRA_AUTH"));
    await settle();
    expect(jira().error?.code).toBe("JIRA_AUTH");
  });

  it("checks again before it reads when a check has failed", async () => {
    await jira().open();
    api.check.mockRejectedValueOnce(jiraError("JIRA_NETWORK"));
    await jira().refresh(false);
    expect(jira().error?.code).toBe("JIRA_NETWORK");

    await jira().select("ABC-1");

    expect(api.check).toHaveBeenCalledTimes(3);
    expect(jira().detail?.value.key).toBe("ABC-1");
    expect(jira().error).toBeNull();
  });
});

describe("another account", () => {
  it("takes nothing from the one before", async () => {
    await jira().open();
    await jira().select("ABC-1");
    const old = deferred<JiraPage>();
    api.list.mockReturnValueOnce(old.promise);
    void jira().refresh(true);
    await settle();
    api.check.mockResolvedValueOnce(jiraContext(2));
    api.list.mockResolvedValueOnce(jiraPage("ABC-8"));

    await jira().refresh(false);
    old.resolve(jiraPage("ABC-1"));
    await settle();

    expect(jira().context).toEqual(jiraContext(2));
    expect(jira().pages.assigned?.value).toEqual(jiraPage("ABC-8"));
    // A key names the same issue only on the same site.
    expect(jira().selected).toBe("ABC-1");
    expect(api.issue).toHaveBeenLastCalledWith(
      jiraContext(2),
      "ABC-1",
      expect.any(Number),
    );
  });

  it("on another site selects nothing", async () => {
    await jira().open();
    await jira().select("ABC-1");
    api.check.mockResolvedValueOnce(jiraContext(2, OTHER_SITE));

    await jira().refresh(false);

    expect(jira().selected).toBeNull();
    expect(jira().detail).toBeNull();
    expect(api.issue).toHaveBeenCalledTimes(1);
    expect(jira().elsewhere).toBeNull();
  });

  it("is noticed when the user refreshes, however new the last check is", async () => {
    await jira().open();
    await jira().select("ABC-1");
    // As acli answers once the user has logged in with it elsewhere.
    const answer = deferred<JiraContext>();
    api.check.mockReturnValueOnce(answer.promise);
    api.list.mockResolvedValue(jiraPage("ABC-8"));
    api.issue.mockResolvedValue(jiraIssue("ABC-1", { title: "New" }));
    const shown = new Set<string>();
    const stop = useJiraStore.subscribe(({ context, pages, detail }) => {
      const keys = pages.assigned?.value.rows.map(({ key }) => key);
      shown.add(`${context?.generation} ${keys} ${detail?.value.title}`);
    });

    void jira().refresh(true);
    await settle();
    // The list that is there can be read meanwhile.
    expect([...shown]).toEqual(["1 ABC-1,ABC-2 Title of ABC-1"]);
    expect(api.list).toHaveBeenCalledTimes(1);
    answer.resolve(jiraContext(2));
    await settle();
    stop();

    expect([...shown].filter((it) => /^1 .*(ABC-8|New)/.test(it))).toEqual([]);
    expect([...shown].at(-1)).toBe("2 ABC-8 New");
  });

  it("is not shown by what was still asked before the user refreshed", async () => {
    await jira().open();
    const list = deferred<JiraPage>();
    const issue = deferred<JiraIssue>();
    api.list.mockReturnValueOnce(list.promise);
    api.issue.mockReturnValueOnce(issue.promise);
    void jira().changeTab("team");
    void jira().select("ABC-1");
    const answer = deferred<JiraContext>();
    api.check.mockReturnValueOnce(answer.promise);
    void jira().refresh(true);

    list.resolve(teamPage("sprint", "ABC-8"));
    issue.resolve(jiraIssue("ABC-1", { title: "New" }));
    await settle();
    expect(jira().context).toEqual(jiraContext());
    expect(jira().pages.team).toBeUndefined();
    expect(jira().detail).toBeNull();
    // What the user turns to meanwhile waits as well.
    void jira().select("ABC-2");
    await settle();
    expect(api.issue).toHaveBeenCalledTimes(1);

    answer.resolve(jiraContext(2));
    await settle();
    expect(jira().pages.team).toBeDefined();
    expect(jira().detail?.value.key).toBe("ABC-2");
  });

  it("is looked up when Rust refuses the one that was known", async () => {
    await jira().open();
    await jira().select("ABC-1");
    api.list.mockRejectedValueOnce(jiraError("JIRA_CONTEXT"));
    api.issue.mockRejectedValueOnce(jiraError("JIRA_CONTEXT"));
    api.check
      .mockResolvedValueOnce(jiraContext())
      .mockResolvedValueOnce(jiraContext(2));

    await jira().refresh(true);

    expect(api.check).toHaveBeenCalledTimes(3);
    expect(api.list).toHaveBeenCalledTimes(3);
    expect(api.issue).toHaveBeenCalledTimes(3);
    expect(api.list.mock.lastCall?.[0]).toEqual(jiraContext(2));
    expect(jira().detail?.value.key).toBe("ABC-1");
    expect(jira().error).toBeNull();
  });

  it("is not looked up without end", async () => {
    await jira().open();
    api.list.mockRejectedValue(jiraError("JIRA_CONTEXT"));

    await jira().refresh(true);

    expect(api.check).toHaveBeenCalledTimes(3);
    expect(api.list).toHaveBeenCalledTimes(3);
    expect(jira().error?.code).toBe("JIRA_CONTEXT");
  });
});

describe("what the user has written for Claude", () => {
  const draft = { ...NEW_DRAFT, note: "Only the web page" };

  it("stays when the issue is read again, left, and the view closed", async () => {
    await jira().open();
    await jira().select("ABC-1");
    jira().setDraft("ABC-1", draft);
    await jira().refresh(true);
    await jira().select("ABC-2");
    jira().close();
    await jira().open();
    expect(jira().drafts).toEqual({ "ABC-1": draft });
    jira().setDraft("ABC-2", NEW_DRAFT);
    jira().setDraft("ABC-1", null);
    expect(jira().drafts).toEqual({ "ABC-2": NEW_DRAFT });
  });

  it.each([
    ["account", jiraContext(2)],
    ["site", jiraContext(1, OTHER_SITE)],
  ])("is gone with another %s", async (_, context) => {
    await jira().open();
    jira().setDraft("ABC-1", draft);
    api.check.mockResolvedValue(context);
    await jira().refresh(false);
    expect(jira().drafts).toEqual({});
  });
});

describe("giving an issue to Claude", () => {
  it("opens it, and says once which one it was", async () => {
    await jira().open();
    await jira().give("ABC-1");
    expect(jira()).toMatchObject({ selected: "ABC-1", giving: "ABC-1" });
    expect(jira().detail?.value.key).toBe("ABC-1");
    await jira().select("ABC-2");
    expect(jira().giving).toBeNull();
    await jira().give("ABC-1");
    jira().close();
    expect(jira().giving).toBeNull();
  });
});

describe("what the lists know of an issue", () => {
  it("is what was read last, in whichever tab", async () => {
    api.list.mockImplementation(async (_context, tab) => ({
      ...jiraPage(),
      rows: [
        jiraRow("ABC-1", { mine: tab === "assigned" }),
        ...(tab === "assigned" ? [jiraRow("ABC-2")] : []),
      ],
    }));
    await jira().open();
    expect(rowOf(jira(), "ABC-1")?.mine).toBe(true);
    later(1000);
    await jira().changeTab("team");
    expect(rowOf(jira(), "ABC-1")?.mine).toBe(false);
    expect(rowOf(jira(), "ABC-2")?.mine).toBe(true);
    expect(rowOf(jira(), "ABC-9")).toBeNull();
    await jira().changeTab("assigned");
    later(1000);
    await jira().refresh(true);
    expect(rowOf(jira(), "ABC-1")?.mine).toBe(true);
  });
});

describe("an issue from the header of a terminal", () => {
  const target = { site: SITE, key: "ABC-7" };
  const foreign = { site: OTHER_SITE, key: "ABC-1" };

  it("is opened, also when no list has it", async () => {
    await jira().open(target);
    expect(jira().selected).toBe("ABC-7");
    expect(jira().detail?.value.key).toBe("ABC-7");
    expect(jira().elsewhere).toBeNull();
  });

  it("of another site is never read", async () => {
    await jira().open();
    await jira().select("ABC-1");
    jira().close();
    later(500_000);

    await jira().open(foreign);

    expect(jira().elsewhere).toEqual(foreign);
    expect(jira().selected).toBeNull();
    expect(api.issue).toHaveBeenCalledTimes(1);
    expect(api.list).toHaveBeenCalledTimes(2);

    await jira().select("ABC-2");
    expect(jira().elsewhere).toBeNull();
  });

  it("is opened once the user has changed to its site", async () => {
    await jira().open(foreign);
    api.check.mockResolvedValueOnce(jiraContext(2, OTHER_SITE));

    await jira().refresh(false);

    expect(jira().elsewhere).toBeNull();
    expect(jira().selected).toBe("ABC-1");
    expect(api.issue).toHaveBeenCalledWith(
      jiraContext(2, OTHER_SITE),
      "ABC-1",
      expect.any(Number),
    );
  });

  it("is not forgotten when the connection fails first", async () => {
    api.check.mockRejectedValueOnce(jiraError("JIRA_NETWORK"));
    await jira().open(target);
    expect(jira().selected).toBeNull();

    await jira().refresh(true);

    expect(jira().detail?.value.key).toBe("ABC-7");
  });

  it("does not come back after the user has chosen another", async () => {
    await jira().open();
    jira().close();
    const answer = deferred<JiraContext>();
    api.check.mockReturnValueOnce(answer.promise);
    void jira().open(target);
    expect(jira().selected).toBe("ABC-7");
    void jira().select("ABC-2");

    answer.resolve(jiraContext());
    await settle();

    expect(jira().selected).toBe("ABC-2");
    expect(jira().detail?.value.key).toBe("ABC-2");
    expect(api.issue).toHaveBeenCalledTimes(1);
  });

  it("does not leave its warning behind", async () => {
    await jira().open(foreign);
    jira().close();
    expect(jira().elsewhere).toBeNull();
    await jira().open();
    expect(jira().elsewhere).toBeNull();
  });
});
