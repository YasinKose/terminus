import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  resetSessionMemoryForTests,
  RETRY_AFTER_MS,
  SAVE_AFTER_MS,
  setSessionMemoryApi,
  useSessionMemory,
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
