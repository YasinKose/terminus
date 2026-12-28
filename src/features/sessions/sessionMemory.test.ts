import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  resetSessionMemoryForTests,
  RETRY_AFTER_MS,
  SAVE_AFTER_MS,
  setSessionMemoryApi,
  useSessionMemory,
  type JiraLink,
} from "./sessionMemory";

const CLAUDE = "0f9a4c1e-7c1d-4a43-9f3e-0d3c5a1b2c3d";
const saveSetting = vi.fn(async (_key: string, _value: unknown) => undefined);
const memory = () => useSessionMemory.getState();

beforeEach(() => {
  vi.useFakeTimers();
  saveSetting.mockReset().mockResolvedValue(undefined);
  resetSessionMemoryForTests();
  setSessionMemoryApi({ saveSetting });
});
afterEach(() => vi.useRealTimers());

describe("session memory", () => {
  it("restores only valid entries of terminals that still exist", () => {
    memory().hydrate(
      {
        a: { title: "Claude · Refunds", claude: CLAUDE, autoResume: true },
        b: { title: 4, claude: "x; rm -rf /" },
        c: "nonsense",
        gone: { title: "Old" },
      },
      new Set(["a", "b", "c"]),
    );
    expect(memory().entries).toEqual({
      a: { title: "Claude · Refunds", claude: CLAUDE, autoResume: true },
    });
    memory().hydrate("broken", new Set(["a"]));
    expect(memory().entries).toEqual({});
  });

  it("restores that a terminal was stopped, and where", () => {
    memory().hydrate(
      {
        a: { stopped: true, cwd: "/shop/api", claude: CLAUDE },
        b: { stopped: "yes", cwd: 4, title: "Kept" },
        // A folder says nothing about one that was not stopped.
        c: { cwd: "/shop" },
      },
      new Set(["a", "b", "c"]),
    );
    expect(memory().entries).toEqual({
      a: { stopped: true, cwd: "/shop/api", claude: CLAUDE },
      b: { title: "Kept" },
    });
  });

  it("writes many changes at once", () => {
    memory().remember("a", { title: "one" });
    memory().remember("a", { title: "two" });
    memory().remember("b", { claude: CLAUDE });
    expect(saveSetting).not.toHaveBeenCalled();
    vi.advanceTimersByTime(SAVE_AFTER_MS);
    expect(saveSetting).toHaveBeenCalledTimes(1);
    expect(saveSetting).toHaveBeenCalledWith("sessionMemory", {
      a: { title: "two" },
      b: { claude: CLAUDE },
    });
  });

  it("does not write when nothing changed", () => {
    memory().remember("a", { title: "one" });
    vi.advanceTimersByTime(SAVE_AFTER_MS);
    memory().remember("a", { title: "one" });
    memory().forget("unknown");
    vi.advanceTimersByTime(SAVE_AFTER_MS);
    expect(saveSetting).toHaveBeenCalledTimes(1);
  });

  it("removes single values and whole terminals", () => {
    memory().remember("a", { title: "one", claude: CLAUDE });
    memory().remember("a", { claude: undefined });
    expect(memory().entries.a).toEqual({ title: "one" });
    memory().forget("a");
    expect(memory().entries).toEqual({});
  });

  it("writes again after a failed save", async () => {
    saveSetting.mockRejectedValueOnce(new Error("disk full"));
    memory().remember("a", { title: "one" });
    await vi.advanceTimersByTimeAsync(SAVE_AFTER_MS);
    await memory().flush();
    expect(saveSetting).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(RETRY_AFTER_MS);
    expect(saveSetting).toHaveBeenCalledTimes(2);
  });

  it("tries a failed save again by itself", async () => {
    saveSetting.mockRejectedValueOnce(new Error("disk full"));
    memory().remember("a", { title: "one" });
    await expect(memory().flush()).rejects.toThrow("disk full");
    await vi.advanceTimersByTimeAsync(RETRY_AFTER_MS);
    expect(saveSetting).toHaveBeenCalledTimes(2);
  });

  it("waits for a save that is under way, and hears when it fails", async () => {
    let fail = (_error: Error) => {};
    saveSetting.mockReturnValueOnce(
      new Promise<undefined>((_resolve, reject) => (fail = reject)),
    );
    memory().remember("a", { stopped: true });
    memory().remember("b", { stopped: true });
    const first = memory().flush();
    const second = memory().flush();
    const isDone = vi.fn();
    second.then(isDone, isDone);
    await vi.advanceTimersByTimeAsync(0);
    expect(isDone).not.toHaveBeenCalled();
    fail(new Error("disk full"));
    await expect(first).rejects.toThrow("disk full");
    await expect(second).rejects.toThrow("disk full");
    expect(saveSetting).toHaveBeenCalledTimes(1);
  });

  it("lets no older save end after a newer one", async () => {
    let finish = () => {};
    saveSetting.mockReturnValueOnce(
      new Promise<undefined>((resolve) => (finish = () => resolve(undefined))),
    );
    memory().remember("a", { stopped: true });
    const first = memory().flush();
    memory().remember("b", { stopped: true });
    const second = memory().flush();
    await vi.advanceTimersByTimeAsync(0);
    expect(saveSetting).toHaveBeenCalledTimes(1);
    finish();
    await Promise.all([first, second]);
    expect(saveSetting).toHaveBeenCalledTimes(2);
    expect(saveSetting.mock.lastCall?.[1]).toEqual({
      a: { stopped: true },
      b: { stopped: true },
    });
  });

  it("saves what is new also when the save before it fails", async () => {
    saveSetting.mockRejectedValueOnce(new Error("disk full"));
    memory().remember("a", { stopped: true });
    const first = memory().flush();
    memory().remember("b", { stopped: true });
    const second = memory().flush();
    await expect(first).rejects.toThrow("disk full");
    await expect(second).resolves.toBeUndefined();
  });

  it("says so when asked to save now, but never keeps the app open", async () => {
    saveSetting.mockRejectedValue(new Error("disk full"));
    memory().remember("a", { title: "one" });
    await expect(memory().flush()).rejects.toThrow("disk full");
    await expect(memory().freeze()).resolves.toBeUndefined();
  });

  it("keeps what it knew when the app closes its terminals", async () => {
    memory().remember("a", { claude: CLAUDE });
    await memory().freeze();
    memory().remember("a", { claude: undefined });
    memory().forget("a");
    await memory().flush();
    expect(saveSetting).toHaveBeenCalledTimes(1);
    expect(memory().entries.a).toEqual({ claude: CLAUDE });
    memory().thaw();
    memory().forget("a");
    expect(memory().entries).toEqual({});
  });

  it("saves later what could not be saved when quitting was called off", async () => {
    saveSetting.mockRejectedValueOnce(new Error("disk full"));
    memory().remember("a", { title: "one" });
    await memory().freeze();
    memory().thaw();
    await vi.advanceTimersByTimeAsync(SAVE_AFTER_MS);
    expect(saveSetting).toHaveBeenCalledTimes(2);
  });
});

describe("the issue that a terminal works on", () => {
  const SITE = "https://example.atlassian.net";
  const link = (key: string, title = `Title of ${key}`): JiraLink => ({
    site: SITE,
    key,
    title,
  });
  const issues = () =>
    Object.fromEntries(
      Object.entries(memory().entries).map(([id, { jira }]) => [id, jira?.key]),
    );

  it("restores only what can be one, of terminals that still exist", () => {
    const broken = [
      { ...link("ABC-1"), site: "http://example.atlassian.net" },
      { ...link("ABC-1"), site: `${SITE}/browse` },
      { ...link("ABC-1"), site: "https://user@example.atlassian.net" },
      { ...link("ABC-1"), key: "abc-1" },
      { ...link("ABC-1"), key: "ABC-1\nrm" },
      { ...link("ABC-1"), title: 4 },
      "ABC-1",
      null,
    ];
    memory().hydrate(
      {
        ...Object.fromEntries(
          broken.map((jira, index) => [`b${index}`, { title: "Kept", jira }]),
        ),
        // Nothing else of the issue comes along.
        a: { jira: { ...link("ABC-2"), description: "secret" } },
        long: { jira: link("A_2B-34", "x".repeat(300)) },
        odd: { jira: link("ABC-3", "One\u001b[31m\n t\u200bwo\u202e ❤️") },
        // Nobody could see it, also not the parts that belong to letters.
        blank: { jira: link("ABC-6", " \u0007\u200b\u200d\ufe0f") },
        cut: { jira: link("ABC-5", `${"x".repeat(199)}🙂 more`) },
        gone: { jira: link("ABC-4") },
      },
      new Set([
        ...broken.map((_, index) => `b${index}`),
        "a",
        "long",
        "odd",
        "blank",
        "cut",
      ]),
    );
    const { a, long, odd, blank, cut, gone, ...others } = memory().entries;
    expect(a).toEqual({ jira: link("ABC-2") });
    expect(long.jira?.title).toHaveLength(200);
    expect(odd.jira?.title).toBe("One [31m two ❤️");
    expect(blank).toEqual({ jira: link("ABC-6", "ABC-6") });
    expect(cut.jira?.title).toBe("x".repeat(199));
    expect(gone).toBeUndefined();
    expect(Object.values(others)).toEqual(broken.map(() => ({ title: "Kept" })));
  });

  it("gives an issue to the first terminal when two were saved with it", () => {
    memory().hydrate(
      {
        a: { title: "One", jira: link("ABC-1") },
        b: { title: "Two", jira: link("ABC-1", "Another title") },
        c: { jira: link("ABC-1") },
        // The same key on another site is another issue.
        d: { jira: { ...link("ABC-1"), site: "https://other.atlassian.net" } },
      },
      new Set(["a", "b", "c", "d"]),
    );
    expect(memory().entries).toEqual({
      a: { title: "One", jira: link("ABC-1") },
      b: { title: "Two" },
      d: { jira: { ...link("ABC-1"), site: "https://other.atlassian.net" } },
    });
  });

  it("reassignment is atomic", async () => {
    memory().remember("old", { title: "Old", claude: CLAUDE });
    expect(memory().linkIssue("old", link("ABC-1"), null)).toBe(true);
    await memory().flush();
    saveSetting.mockClear();
    const seen: ReturnType<typeof issues>[] = [];
    const stop = useSessionMemory.subscribe(() => seen.push(issues()));

    expect(memory().linkIssue("new", link("ABC-1", "Renamed"), "old")).toBe(
      true,
    );

    stop();
    // Never with two terminals, and never with none.
    expect(seen).toEqual([{ old: undefined, new: "ABC-1" }]);
    await vi.advanceTimersByTimeAsync(SAVE_AFTER_MS);
    expect(saveSetting).toHaveBeenCalledExactlyOnceWith("sessionMemory", {
      old: { title: "Old", claude: CLAUDE },
      new: { jira: link("ABC-1", "Renamed") },
    });
  });

  it("leaves nothing of a terminal of which only the issue was known", () => {
    memory().linkIssue("old", link("ABC-1"), null);
    memory().linkIssue("new", link("ABC-1"), "old");
    expect(memory().entries).toEqual({ new: { jira: link("ABC-1") } });
  });

  it("does not take an issue from a terminal that nobody has named", () => {
    memory().linkIssue("other", link("ABC-1"), null);
    const before = memory().entries;
    expect(memory().linkIssue("new", link("ABC-1"), null)).toBe(false);
    expect(memory().linkIssue("new", link("ABC-1"), "old")).toBe(false);
    expect(memory().entries).toBe(before);
    // The one that had it was closed meanwhile.
    memory().forget("other");
    expect(memory().linkIssue("new", link("ABC-1"), "other")).toBe(true);
  });

  it("gives a terminal another issue in place of the one it had", () => {
    memory().linkIssue("a", link("ABC-1"), null);
    expect(memory().linkIssue("a", link("ABC-2"), null)).toBe(true);
    expect(issues()).toEqual({ a: "ABC-2" });
  });

  it("changes nothing once the app closes its terminals", async () => {
    await memory().freeze();
    expect(memory().linkIssue("a", link("ABC-1"), null)).toBe(false);
    expect(memory().entries).toEqual({});
  });

  it("resume metadata survives", () => {
    const known = {
      title: "Refunds",
      claude: CLAUDE,
      claudeTitle: "Refund flow",
      stopped: true,
      cwd: "/shop",
    };
    memory().remember("a", known);
    memory().linkIssue("a", link("ABC-1"), null);
    expect(memory().entries.a).toEqual({ ...known, jira: link("ABC-1") });
    // Another conversation is about the same issue.
    memory().remember("a", { claude: undefined, claudeTitle: undefined });
    expect(memory().entries.a?.jira).toEqual(link("ABC-1"));
    memory().remember("a", { claude: CLAUDE });
    memory().remember("a", { jira: undefined });
    expect(memory().entries.a).toEqual({
      title: "Refunds",
      claude: CLAUDE,
      stopped: true,
      cwd: "/shop",
    });
  });
});
