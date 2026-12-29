import { render } from "@testing-library/react";
import { createElement, StrictMode, useEffect } from "react";
import { toast } from "sonner";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useSettingsStore } from "@/features/settings/settingsStore";
import type { SettingsApi } from "@/lib/tauri/settings";
import type {
  JiraContext,
  JiraIssue,
  JiraPage,
  JiraRow,
  JiraStatus,
} from "@/lib/tauri/jira";
import {
  fakeJiraApi,
  jiraContext,
  jiraError,
  jiraIssue,
  jiraPage,
  jiraRow,
  OTHER_SITE,
  SITE,
  STATUSES,
  teamPage,
} from "@/test/jiraApi";
import { groupIssues } from "./groupIssues";
import {
  moveId,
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
  [api.check, api.list, api.issue, api.statuses, api.move]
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

  it("notes the codes of the projects, and nothing else of the issues", async () => {
    const saveSetting = vi.fn(async () => {});
    useSettingsStore.getState().setApi({ saveSetting } as Partial<SettingsApi> as SettingsApi);
    useSettingsStore.getState().hydrateFromBootstrap({});
    api.list.mockResolvedValue(jiraPage("ABC-1", "WEB_2-7", "ABC-2"));
    await jira().open();
    await jira().refresh(true);
    expect(api.list).toHaveBeenCalledTimes(2);
    expect(saveSetting.mock.calls).toEqual([
      ["jira.projects", { site: SITE, codes: ["ABC", "WEB_2"] }],
    ]);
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

  it("tries an issue again that is opened again after it has failed", async () => {
    await jira().open();
    await jira().select("ABC-1");
    api.issue.mockRejectedValueOnce(jiraError("JIRA_NETWORK"));
    await jira().refresh(true);
    expect(jira().detailError?.code).toBe("JIRA_NETWORK");
    await jira().select(null);
    api.issue.mockClear();
    await jira().select("ABC-1");
    expect(api.issue).toHaveBeenCalledTimes(1);
    await jira().select(null);
    await jira().select("ABC-1");
    expect(api.issue).toHaveBeenCalledTimes(1);
  });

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

describe("changing a status", () => {
  const [OPEN, REVIEW, DONE] = STATUSES;
  const ID = moveId({ ...jiraContext(), key: "ABC-1" });
  /** As Rust answers when it does not know, or was told not to look. */
  const UNKNOWN = jiraError("JIRA_UNCONFIRMED");
  const has = (status: JiraStatus) =>
    api.issue.mockImplementation(async (_context, key) =>
      jiraIssue(key, { status }),
    );
  const statusShown = () => jira().detail?.value.status;
  const rows = () => jira().pages.assigned?.value.rows;
  const move = () => jira().moves[ID];
  const reads = () => api.list.mock.calls.length + api.issue.mock.calls.length;
  /** The user has the menu of the issue open, and has confirmed. */
  const send = () => {
    jira().chooseStatus("ABC-1");
    const answer = deferred<JiraStatus>();
    api.move.mockReturnValueOnce(answer.promise);
    return { ...answer, sent: jira().move("ABC-1", REVIEW.name) };
  };
  /** What the lists show, from the tab that was read first. */
  const statusesOf = (key: string) =>
    (["assigned", "team"] as const).map(
      (tab) =>
        jira().pages[tab]?.value.rows.find((row) => row.key === key)?.status
          .name,
    );
  /** What a search of Jira gives, for both tabs. */
  const finds = (...rows: JiraRow[]) =>
    api.list.mockImplementation(async (_context, tab) => ({
      ...teamPage(tab === "team" ? "sprint" : null),
      rows,
    }));
  const said = {
    success: vi.spyOn(toast, "success"),
    warning: vi.spyOn(toast, "warning"),
    error: vi.spyOn(toast, "error"),
  };
  const news = () =>
    Object.entries(said).flatMap(([kind, { mock }]) =>
      mock.calls.map(([title]) => `${kind}: ${title}`),
    );

  beforeEach(async () => {
    for (const spy of Object.values(said)) spy.mockClear();
    await jira().open();
    await jira().select("ABC-1");
  });

  it("asks for the statuses with the account that is known", async () => {
    await expect(jira().statuses("ABC-1")).resolves.toEqual(STATUSES);
    expect(api.statuses).toHaveBeenCalledWith(
      jiraContext(),
      "ABC-1",
      Math.max(...numbers()),
    );
    expect(jira().pending).toEqual({});
  });

  it("says why the statuses cannot be read, and only there", async () => {
    api.statuses.mockRejectedValueOnce(jiraError("JIRA_NETWORK"));
    await expect(jira().statuses("ABC-1")).rejects.toMatchObject({
      code: "JIRA_NETWORK",
    });
    expect(jira().error).toBeNull();
    expect(jira().pending).toEqual({});

    // Without a login nothing else can be read either.
    api.statuses.mockRejectedValueOnce(jiraError("JIRA_AUTH"));
    await expect(jira().statuses("ABC-1")).rejects.toBeDefined();
    expect(jira().error?.code).toBe("JIRA_AUTH");
  });

  it("looks again whose Jira it is when Rust refuses the known one", async () => {
    api.check.mockResolvedValue(jiraContext(2));
    api.statuses.mockRejectedValueOnce(jiraError("JIRA_CONTEXT"));
    await expect(jira().statuses("ABC-1")).rejects.toBeDefined();
    await settle();
    expect(jira().context).toEqual(jiraContext(2));

    api.check.mockResolvedValue(jiraContext(3));
    api.move.mockRejectedValueOnce(jiraError("JIRA_CONTEXT"));
    await jira().move("ABC-1", REVIEW.name);
    await settle();
    expect(jira().context).toEqual(jiraContext(3));
    expect(api.move).toHaveBeenCalledTimes(1);
    expect(news()).toEqual(["error: ABC-1 was not changed"]);
    expect(jira().moves).toEqual({});
  });

  it("shows the new status only once Jira has it, and reads both tabs", async () => {
    await jira().changeTab("team");
    await jira().changeTab("assigned");
    api.list.mockClear();
    api.issue.mockClear();
    const { resolve, sent } = send();
    await settle();
    expect(jira().moving).toBe(ID);
    expect(move()).toMatchObject({ to: "In Review", state: "sending" });
    expect(statusShown()).toEqual(OPEN);
    expect(reads()).toBe(0);
    expect(api.move).toHaveBeenCalledWith(
      jiraContext(),
      "ABC-1",
      "In Review",
      Math.max(...numbers()),
    );

    finds(jiraRow("ABC-1", { status: REVIEW }));
    resolve(REVIEW);
    await sent;
    expect(statusShown()).toEqual(REVIEW);
    expect(jira().moving).toBeNull();
    expect(jira().moves).toEqual({});
    expect(jira().choosing).toBeNull();
    expect(news()).toEqual(["success: ABC-1 is now In Review"]);
    await settle();
    // The tab that is not in sight, once it is.
    expect(api.list.mock.calls.map(([, tab]) => tab)).toEqual(["assigned"]);
    await jira().changeTab("team");
    await jira().changeTab("assigned");
    expect(api.list.mock.calls.map(([, tab]) => tab)).toEqual([
      "assigned",
      "team",
    ]);
  });

  describe("in the lists", () => {
    const row = (status: JiraStatus) => jiraRow("ABC-1", { status });
    const change = async (status = REVIEW) => {
      const { resolve, sent } = send();
      resolve(status);
      return sent;
    };

    beforeEach(async () => {
      finds(row(OPEN), jiraRow("ABC-2"));
      await jira().refresh(true);
      await jira().changeTab("team");
      await jira().changeTab("assigned");
      api.list.mockClear();
    });

    it("is there at once, for this issue in both tabs", async () => {
      api.list.mockReturnValue(new Promise(() => undefined));
      void change();
      await settle();
      expect(jira().pending.list).toBeDefined();
      expect(statusesOf("ABC-1")).toEqual(["In Review", "In Review"]);
      expect(rowOf(jira(), "ABC-1")?.status).toEqual(REVIEW);
      expect(statusesOf("ABC-2")).toEqual(["Open", "Open"]);
    });

    it("is not taken back by an answer that is older than it", async () => {
      await change();
      expect(api.list).toHaveBeenCalledTimes(1);
      expect(statusesOf("ABC-1")).toEqual(["In Review", "In Review"]);

      // It is read again whenever the user comes back to it.
      later(60_000);
      await jira().refresh(false);
      await jira().changeTab("team");
      expect(api.list).toHaveBeenCalledTimes(3);
      expect(statusesOf("ABC-1")).toEqual(["In Review", "In Review"]);

      // Nothing does that by itself.
      await vi.advanceTimersByTimeAsync(59_000);
      expect(api.list).toHaveBeenCalledTimes(3);
    });

    it("is read no more once an answer has it", async () => {
      await change();
      finds(row(REVIEW));
      await jira().refresh(false);
      expect(api.list).toHaveBeenCalledTimes(2);
      await jira().refresh(false);
      expect(api.list).toHaveBeenCalledTimes(2);
      expect(statusesOf("ABC-1")).toEqual(["In Review", "In Review"]);
    });

    it("hides no change by somebody else for more than two minutes", async () => {
      await change();
      finds(row(DONE));
      later(120_000);
      await jira().refresh(false);
      expect(statusesOf("ABC-1")).toEqual(["In Review", "In Review"]);
      later(1);
      await jira().refresh(false);
      expect(statusesOf("ABC-1")).toEqual(["Done", "In Review"]);
      await jira().changeTab("team");
      expect(statusesOf("ABC-1")).toEqual(["Done", "Done"]);
      api.list.mockClear();
      await jira().changeTab("assigned");
      expect(api.list).not.toHaveBeenCalled();
    });

    it("follows the issue itself, which is never behind", async () => {
      await change();
      has(DONE);
      await jira().refresh(true);
      expect(statusShown()).toEqual(DONE);
      expect(statusesOf("ABC-1")).toEqual(["Done", "Done"]);
      later(120_001);
      await jira().refresh(false);
      expect(statusesOf("ABC-1")[0]).toBe("Open");
    });

    it("stays when it is done, until an answer no longer has it", async () => {
      await change(DONE);
      const groups = () =>
        groupIssues(rows() ?? [], "").map(({ status, rows: these }) => [
          status.name,
          ...these.map(({ key }) => key),
        ]);
      expect(groups()).toEqual([
        ["Open", "ABC-2"],
        ["Done", "ABC-1"],
      ]);
      finds(jiraRow("ABC-2"));
      await jira().refresh(false);
      expect(groups()).toEqual([["Open", "ABC-2"]]);
    });

    it("is waited for in a list that does not have the issue yet", async () => {
      await change();
      finds(jiraRow("ABC-2"));
      const read = () => api.list.mock.calls.length;
      await jira().refresh(false);
      const before = read();
      later(60_000);
      await jira().refresh(false);
      expect(read()).toBe(before + 1);
      finds(row(REVIEW), jiraRow("ABC-2"));
      await jira().refresh(false);
      expect(statusesOf("ABC-1")[0]).toBe("In Review");
      await jira().refresh(false);
      expect(read()).toBe(before + 2);
    });

    it("is not waited for longer than two minutes, nor when it is done", async () => {
      await change();
      finds(jiraRow("ABC-2"));
      later(120_001);
      await jira().refresh(false);
      api.list.mockClear();
      await jira().refresh(false);
      expect(api.list).not.toHaveBeenCalled();

      has(OPEN);
      await jira().refresh(true);
      await change(DONE);
      api.list.mockClear();
      await jira().refresh(false);
      expect(api.list).not.toHaveBeenCalled();
    });

    it.each([
      ["account", jiraContext(2)],
      ["site", jiraContext(2, OTHER_SITE)],
    ])("is nothing that another %s is told", async (_what, context) => {
      await change();
      api.check.mockResolvedValue(context);
      // It does not say itself what it has.
      api.issue.mockRejectedValue(jiraError("JIRA_NETWORK"));
      await jira().refresh(true);
      expect(jira().context).toEqual(context);
      expect(statusesOf("ABC-1")).toEqual(["Open", undefined]);
    });

    it("is not kept against a later change that nobody has seen", async () => {
      await change();
      has(REVIEW);
      await jira().refresh(false);
      jira().chooseStatus("ABC-1");
      api.move.mockRejectedValueOnce(UNKNOWN);
      await jira().move("ABC-1", DONE.name);
      finds(row(DONE));
      await jira().refresh(false);
      expect(statusesOf("ABC-1")[0]).toBe("Done");
    });

    it("is also there when only a later look has found it", async () => {
      const { reject, sent } = send();
      reject(UNKNOWN);
      await sent;
      expect(statusesOf("ABC-1")).toEqual(["Open", "Open"]);
      has(REVIEW);
      await jira().refresh(true);
      expect(news()).toEqual(["success: ABC-1 is now In Review"]);
      expect(statusesOf("ABC-1")).toEqual(["In Review", "In Review"]);
    });
  });

  it("sends nothing twice", async () => {
    const { resolve, sent } = send();
    void jira().move("ABC-1", REVIEW.name);
    void jira().move("ABC-1", DONE.name);
    await jira().select("ABC-2");
    void jira().move("ABC-2", DONE.name);
    jira().close();
    await jira().open();
    void jira().move("ABC-2", DONE.name);
    await settle();
    expect(api.move).toHaveBeenCalledTimes(1);

    resolve(REVIEW);
    await sent;
    await settle();
    void jira().move("ABC-2", DONE.name);
    expect(api.move).toHaveBeenCalledTimes(2);
  });

  it("changes only the issue that is before the user", async () => {
    await jira().move("ABC-2", DONE.name);
    await jira().select(null);
    await jira().move("ABC-1", DONE.name);
    // Its key can be that of another one for this account.
    const answer = deferred<JiraIssue>();
    api.issue.mockReturnValueOnce(answer.promise);
    void jira().select("ABC-2");
    await jira().move("ABC-2", DONE.name);
    answer.resolve(jiraIssue("ABC-2"));
    await settle();
    expect(jira().detail?.value.key).toBe("ABC-2");
    jira().close();
    await jira().move("ABC-2", DONE.name);
    expect(api.move).not.toHaveBeenCalled();
  });

  it("does not let what was read before it take its place", async () => {
    const list = deferred<JiraPage>();
    const issue = deferred<JiraIssue>();
    api.list.mockReturnValueOnce(list.promise);
    api.issue.mockReturnValueOnce(issue.promise);
    void jira().refresh(true);
    await settle();
    const { resolve, sent } = send();
    has(REVIEW);
    resolve(REVIEW);
    await sent;
    list.resolve(jiraPage("OLD-1"));
    issue.resolve(jiraIssue("ABC-1", { status: OPEN }));
    await settle();
    expect(statusShown()).toEqual(REVIEW);
    expect(rows()?.map(({ key }) => key)).toEqual(["ABC-1", "ABC-2"]);
  });

  it("leaves another issue alone that the user has gone to", async () => {
    const { resolve, sent } = send();
    const other = deferred<JiraIssue>();
    api.issue.mockReturnValueOnce(other.promise);
    void jira().select("ABC-2");
    resolve(REVIEW);
    await sent;
    other.resolve(jiraIssue("ABC-2"));
    await settle();
    expect(jira().detail?.value).toEqual(jiraIssue("ABC-2"));
    expect(news()).toEqual(["success: ABC-1 is now In Review"]);
  });

  it("keeps all as it was when Jira refuses", async () => {
    const rowsBefore = rows();
    api.list.mockClear();
    api.issue.mockClear();
    const { reject, sent } = send();
    reject({ ...jiraError("JIRA_REFUSED"), details: { sentence: "Not so." } });
    await sent;
    await settle();
    const rowsAfterRefusal = rows();
    expect(rowsAfterRefusal).toEqual(rowsBefore);
    expect(statusShown()).toEqual(OPEN);
    expect(reads()).toBe(0);
    expect(jira().error).toBeNull();
    // Beside the question, which is still open.
    expect(move()).toMatchObject({
      state: "refused",
      error: { details: { sentence: "Not so." } },
    });
    expect(news()).toEqual([]);

    jira().chooseStatus(null);
    expect(jira().moves).toEqual({});
  });

  it("says elsewhere what came of it when the question is gone", async () => {
    const refused = send();
    jira().chooseStatus(null);
    refused.reject({ ...jiraError("JIRA_REFUSED"), details: { sentence: "Not so." } });
    await refused.sent;
    expect(news()).toEqual(["error: ABC-1 was not changed"]);
    expect(said.error.mock.calls[0][1]).toMatchObject({ description: "Not so." });
    // The user knows it by now.
    expect(jira().moves).toEqual({});

    const unknown = send();
    await jira().select("ABC-2");
    unknown.reject({ ...UNKNOWN, details: { sentence: "A field is required." } });
    await unknown.sent;
    expect(news()).toContainEqual(
      expect.stringMatching(/^warning: ABC-1: it is not known/),
    );
    expect(said.warning.mock.calls[0][1]).toMatchObject({
      description: "Jira said: A field is required.",
    });
    // Until it was read again.
    expect(move()).toMatchObject({ state: "unknown", found: null });
  });

  it("takes back that nobody knows it, once it is known", async () => {
    const dismiss = vi.spyOn(toast, "dismiss");
    const shown = () =>
      toast.getToasts().flatMap((one) => ("title" in one ? [one.title] : []));
    const warned = "ABC-1: it is not known whether Jira has changed the status";
    const ends = async () => {
      const { reject, sent } = send();
      await jira().select("ABC-2");
      reject(UNKNOWN);
      await sent;
      api.issue.mockRejectedValueOnce(jiraError("JIRA_NETWORK"));
      await jira().select("ABC-1");
      expect(shown()).toContain(warned);
    };
    // It has worked.
    await ends();
    has(REVIEW);
    await jira().refresh(true);
    expect(shown()).not.toContain(warned);
    expect(shown()).toContain("ABC-1 is now In Review");

    // It has not, and the user reads that in the menu.
    await ends();
    jira().chooseStatus("ABC-1");
    has(OPEN);
    await jira().refresh(true);
    expect(move()).toMatchObject({ found: "Open" });
    jira().chooseStatus(null);
    expect(shown()).not.toContain(warned);

    // One that comes with the last look is not taken back at once.
    const closed = send();
    jira().close();
    closed.reject(UNKNOWN);
    await closed.sent;
    dismiss.mockClear();
    await jira().open();
    expect(shown()).toContain(warned);
    expect(dismiss).not.toHaveBeenCalled();
  });

  it.each(["JIRA_UNCONFIRMED", "JIRA_PROCESS", null])(
    "says neither yes nor no after %s, until the user reads it again",
    async (reason) => {
      for (const [found, isThere] of [
        [REVIEW, true],
        [OPEN, false],
      ] as const) {
        has(OPEN);
        const { reject, sent } = send();
        reject(reason ? jiraError(reason) : new Error("gone"));
        await sent;
        await settle();
        expect(move()).toMatchObject({ state: "unknown", found: null });
        expect(statusShown()).toEqual(OPEN);
        expect(news()).toEqual([]);
        // Nothing goes out before it is known what Jira has.
        await jira().move("ABC-1", REVIEW.name);
        expect(api.move).toHaveBeenCalledTimes(1);

        has(found);
        await jira().refresh(true);
        expect(statusShown()).toEqual(found);
        if (isThere) {
          expect(jira().moves).toEqual({});
          expect(jira().choosing).toBeNull();
          expect(news()).toEqual(["success: ABC-1 is now In Review"]);
        } else {
          expect(move()).toMatchObject({ state: "unknown", found: "Open" });
          expect(news()).toEqual([]);
          await jira().move("ABC-1", REVIEW.name);
          expect(api.move).toHaveBeenCalledTimes(2);
        }
        said.success.mockClear();
        api.move.mockClear();
        has(OPEN);
        await jira().refresh(true);
      }
    },
  );

  it("takes no answer for one that was asked for before", async () => {
    const early = deferred<JiraIssue>();
    const { reject, sent } = send();
    api.issue.mockReturnValueOnce(early.promise);
    void jira().refresh(true);
    await settle();
    reject(UNKNOWN);
    await sent;
    early.resolve(jiraIssue("ABC-1", { status: OPEN }));
    await settle();
    expect(move()).toMatchObject({ state: "unknown", found: null });
  });

  it("takes no answer from between two changes for the second one", async () => {
    has(OPEN);
    const first = send();
    first.reject(UNKNOWN);
    await first.sent;
    await jira().refresh(true);
    expect(move()).toMatchObject({ state: "unknown", found: "Open" });

    const early = deferred<JiraIssue>();
    api.issue.mockReturnValueOnce(early.promise);
    void jira().refresh(true);
    await settle();
    const second = send();
    second.reject(UNKNOWN);
    await second.sent;
    early.resolve(jiraIssue("ABC-1", { status: OPEN }));
    await settle();
    expect(move()).toMatchObject({ state: "unknown", found: null });
  });

  it("asks nothing while the view is closed, and looks when it opens", async () => {
    for (const [answer, found, told] of [
      [REVIEW, REVIEW, "success: ABC-1 is now In Review"],
      [UNKNOWN, REVIEW, "success: ABC-1 is now In Review"],
      [UNKNOWN, OPEN, expect.stringMatching(/^warning: ABC-1: it is not known/)],
    ] as const) {
      for (const spy of Object.values(said)) spy.mockClear();
      has(OPEN);
      await jira().refresh(true);
      const { resolve, reject, sent } = send();
      jira().close();
      const before = requests();
      if ("name" in answer) resolve(answer);
      else reject(answer);
      await sent;
      later(600_000);
      await settle();
      const readsAfterClose = requests() - before;
      expect(readsAfterClose).toBe(0);
      expect(news()).toEqual([]);
      expect(move()).toMatchObject({ state: "sent" });
      expect(statusShown()).toEqual(OPEN);

      has(found);
      api.list.mockClear();
      await jira().open();
      await settle();
      expect(news()).toEqual([told]);
      expect(statusShown()).toEqual(found);
      expect(jira().moves).toEqual({});
      expect(api.list).toHaveBeenCalledTimes(1);
      expect(api.move).toHaveBeenCalledTimes(1);
      api.move.mockClear();
    }
  });

  it("looks as well when it opens for another issue", async () => {
    const { reject, sent } = send();
    jira().close();
    reject(UNKNOWN);
    await sent;
    has(REVIEW);
    api.issue.mockClear();
    await jira().open({ site: SITE, key: "ABC-2" });
    await settle();
    expect(api.issue.mock.calls.map(([, key]) => key)).toEqual([
      "ABC-2",
      "ABC-1",
    ]);
    expect(news()).toEqual(["success: ABC-1 is now In Review"]);
    expect(jira().detail?.value.key).toBe("ABC-2");
  });

  it("looks at once when the view was opened again meanwhile", async () => {
    const { reject, sent } = send();
    jira().close();
    await jira().open();
    expect(jira().moving).toBe(ID);
    expect(news()).toEqual([]);
    has(REVIEW);
    reject(UNKNOWN);
    await sent;
    await settle();
    expect(statusShown()).toEqual(REVIEW);
    expect(news()).toEqual(["success: ABC-1 is now In Review"]);
  });

  it("does not wait for what was asked before Jira had it", async () => {
    const { reject, sent } = send();
    jira().close();
    const early = deferred<JiraIssue>();
    const list = deferred<JiraPage>();
    api.issue.mockReturnValueOnce(early.promise);
    api.list.mockReturnValueOnce(list.promise);
    later(600_000);
    void jira().open();
    await settle();
    has(REVIEW);
    api.list.mockClear();
    reject(UNKNOWN);
    await sent;
    early.resolve(jiraIssue("ABC-1", { status: OPEN }));
    list.resolve(jiraPage("OLD-1"));
    await settle();
    expect(statusShown()).toEqual(REVIEW);
    expect(news()).toEqual(["success: ABC-1 is now In Review"]);
    expect(jira().moves).toEqual({});
    expect(rows()?.map(({ key }) => key)).toEqual(["ABC-1", "ABC-2"]);
    expect(api.list).toHaveBeenCalledTimes(1);
  });

  it("looks at each of those that nobody has seen", async () => {
    api.issue.mockRejectedValue(jiraError("JIRA_NETWORK"));
    for (const key of ["ABC-1", "ABC-2"]) {
      jira().close();
      await jira().open({ site: SITE, key });
      useJiraStore.setState({ detail: { value: jiraIssue(key), at: 0 } });
      const answer = deferred<JiraStatus>();
      api.move.mockReturnValueOnce(answer.promise);
      const sent = jira().move(key, REVIEW.name);
      jira().close();
      answer.reject(UNKNOWN);
      await sent;
    }
    expect(Object.keys(jira().moves)).toHaveLength(2);
    has(REVIEW);
    await jira().open({ site: SITE, key: "ABC-3" });
    await settle();
    expect(jira().moves).toEqual({});
    expect(news()).toEqual([
      "success: ABC-1 is now In Review",
      "success: ABC-2 is now In Review",
      // When the view was opened for the other one.
      expect.stringMatching(/^warning: ABC-1: it is not known/),
    ]);
  });

  it("claims nothing on another site", async () => {
    const { reject, sent } = send();
    jira().close();
    reject(UNKNOWN);
    await sent;
    api.check.mockResolvedValue(jiraContext(2, OTHER_SITE));
    has(REVIEW);
    await jira().open({ site: OTHER_SITE, key: "ABC-1" });
    await settle();
    expect(statusShown()).toEqual(REVIEW);
    expect(news()).toEqual([]);
    expect(move()).toMatchObject({ state: "sent" });
  });

  /** Rust was not to look at the issue then, but it has what Jira has said. */
  it("tells a refusal also when the view was closed meanwhile", async () => {
    const refused = { ...UNKNOWN, details: { sentence: "Not so." } };
    for (const isAsked of [false, true]) {
      said.error.mockClear();
      const { reject, sent } = send();
      jira().close();
      const before = requests();
      reject(refused);
      await sent;
      await settle();
      expect(requests()).toBe(before);
      expect(news()).toEqual([]);

      const answer = deferred<JiraIssue>();
      later(600_000);
      api.issue.mockReturnValueOnce(answer.promise);
      void jira().open();
      await settle();
      // Beside the question, if that is open again by then.
      if (isAsked) jira().chooseStatus("ABC-1");
      answer.resolve(jiraIssue("ABC-1"));
      await settle();
      if (isAsked) {
        expect(move()).toMatchObject({
          state: "refused",
          error: { code: "JIRA_REFUSED", details: { sentence: "Not so." } },
        });
        expect(news()).toEqual([]);
        jira().chooseStatus(null);
      } else {
        expect(news()).toEqual(["error: ABC-1 was not changed"]);
        expect(said.error.mock.calls[0][1]).toMatchObject({ description: "Not so." });
      }
      expect(jira().moves).toEqual({});
    }
  });

  it("believes the issue more than what Jira has said before", async () => {
    const { reject, sent } = send();
    jira().close();
    reject({ ...UNKNOWN, details: { sentence: "Not so." } });
    await sent;
    has(REVIEW);
    await jira().open();
    expect(news()).toEqual(["success: ABC-1 is now In Review"]);
  });

  describe("that nobody has seen, when it cannot be looked up either", () => {
    const looks = () =>
      api.issue.mock.calls.filter(([, key]) => key === "ABC-1").length;

    beforeEach(async () => {
      const { reject, sent } = send();
      jira().close();
      reject(UNKNOWN);
      await sent;
      api.issue.mockImplementation(async (_context, key) => {
        if (key === "ABC-1") throw jiraError("JIRA_NETWORK");
        return jiraIssue(key);
      });
      await jira().open({ site: SITE, key: "ABC-2" });
      await settle();
      api.issue.mockClear();
    });

    it("is told once, and looked up again the next time", async () => {
      const warned = [
        "warning: ABC-1: it is not known whether Jira has changed the status",
      ];
      expect(news()).toEqual(warned);
      expect(move()).toMatchObject({ state: "sent" });
      expect(jira().error).toBeNull();

      await jira().refresh(false);
      expect(looks()).toBe(1);
      expect(news()).toEqual(warned);

      // It has another one than was wanted, which is no news.
      has(OPEN);
      await jira().refresh(false);
      expect(looks()).toBe(2);
      expect(news()).toEqual(warned);
      expect(jira().moves).toEqual({});
      expect(api.move).toHaveBeenCalledTimes(1);
    });

    it("is taken back once it is known", async () => {
      const dismiss = vi.spyOn(toast, "dismiss");
      dismiss.mockClear();
      has(REVIEW);
      await jira().refresh(false);
      expect(news()).toContain("success: ABC-1 is now In Review");
      expect(dismiss).toHaveBeenCalledTimes(1);
      expect(jira().moves).toEqual({});
    });
  });

  it("is not told that it is not known when only something else came first", async () => {
    const { reject, sent } = send();
    jira().close();
    reject(UNKNOWN);
    await sent;
    api.issue.mockImplementation(async (_context, key) => {
      if (key === "ABC-1") throw jiraError("JIRA_CANCELLED");
      return jiraIssue(key);
    });
    await jira().open({ site: SITE, key: "ABC-2" });
    await settle();
    expect(news()).toEqual([]);
    expect(move()).toMatchObject({ state: "sent" });
  });

  describe("belongs to the account that has confirmed it", () => {
    const OTHER = jiraContext(2);
    const AGAIN = jiraContext(3, SITE, 1);
    const isNow = async (context: JiraContext) => {
      api.check.mockResolvedValue(context);
      await jira().refresh(true);
      expect(jira().context).toEqual(context);
    };

    it("so that another one neither settles it nor hears of it", async () => {
      for (const [answer, found, told] of [
        [REVIEW, REVIEW, "success: ABC-1 is now In Review"],
        [UNKNOWN, REVIEW, "success: ABC-1 is now In Review"],
        [UNKNOWN, OPEN, expect.stringMatching(/^warning: ABC-1: it is not/)],
        [
          { ...UNKNOWN, details: { sentence: "Not so." } },
          OPEN,
          "error: ABC-1 was not changed",
        ],
        [jiraError("JIRA_NETWORK"), OPEN, "error: ABC-1 was not changed"],
      ] as const) {
        for (const spy of Object.values(said)) spy.mockClear();
        has(OPEN);
        const { resolve, reject, sent } = send();
        await isNow(OTHER);
        has(found);
        if ("name" in answer) resolve(answer);
        else reject(answer);
        await sent;
        await jira().refresh(true);
        expect(statusShown()).toEqual(found);
        expect(news()).toEqual([]);
        expect(move()).toMatchObject({ state: "sent" });
        expect(jira().moving).toBeNull();
        expect(jira().error).toBeNull();

        await isNow(AGAIN);
        expect(news()).toEqual([told]);
        expect(jira().moves).toEqual({});
        await isNow(jiraContext());
      }
    });

    it("so that another one can change the same issue", async () => {
      const first = send();
      first.reject(UNKNOWN);
      await first.sent;
      expect(move()).toMatchObject({ state: "unknown" });

      await isNow(OTHER);
      const second = send();
      expect(api.move).toHaveBeenLastCalledWith(
        OTHER,
        "ABC-1",
        "In Review",
        expect.any(Number),
      );
      second.resolve(REVIEW);
      await second.sent;
      expect(news()).toEqual(["success: ABC-1 is now In Review"]);
      // That of the first one is still open.
      expect(Object.keys(jira().moves)).toEqual([ID]);
    });

    it("but only one at a time goes to Jira", async () => {
      const { resolve, sent } = send();
      await isNow(OTHER);
      jira().chooseStatus("ABC-1");
      await jira().move("ABC-1", DONE.name);
      expect(api.move).toHaveBeenCalledTimes(1);
      resolve(REVIEW);
      await sent;
      await jira().move("ABC-1", DONE.name);
      expect(api.move).toHaveBeenCalledTimes(2);
    });
  });

  it("does not give an older failure as the reason", async () => {
    api.issue.mockRejectedValueOnce(jiraError("JIRA_NETWORK"));
    await jira().refresh(true);
    expect(jira().detailError?.code).toBe("JIRA_NETWORK");
    const { reject, sent } = send();
    reject(UNKNOWN);
    await sent;
    expect(move()).toMatchObject({ state: "unknown" });
    expect(jira().detailError).toBeNull();
    expect(jira().error).toBeNull();
    // It is read again as before.
    api.issue.mockClear();
    await jira().refresh(false);
    expect(api.issue).toHaveBeenCalledTimes(1);
  });

  it.each(["JIRA_AUTH", "JIRA_MISSING"])(
    "says that the connection is gone after %s",
    async (code) => {
      const { reject, sent } = send();
      reject(jiraError(code));
      await sent;
      expect(jira().error?.code).toBe(code);
      expect(move()).toMatchObject({ state: "refused" });
    },
  );

  it("closes the menu with the issue and with the view", async () => {
    jira().chooseStatus("ABC-1");
    await jira().select("ABC-2");
    expect(jira().choosing).toBeNull();
    jira().chooseStatus("ABC-2");
    jira().close();
    expect(jira().choosing).toBeNull();
    await jira().open();
    jira().chooseStatus("ABC-2");
    api.check.mockResolvedValue(jiraContext(2));
    await jira().refresh(true);
    expect(jira().choosing).toBeNull();
  });
});
