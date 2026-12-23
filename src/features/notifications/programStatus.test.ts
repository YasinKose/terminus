import { afterEach, describe, expect, it, vi } from "vitest";

afterEach(() => {
  vi.useRealTimers();
});
import {
  createProgramStatus,
  isProgramStatusQuery,
  parseProgramStatus,
  type AttentionReason,
} from "./programStatus";

describe("parseProgramStatus", () => {
  it("reads what Claude Code sends", () => {
    expect(
      parseProgramStatus(
        "state=blocked:app=claude-code:kind=permission:msg=dHJ1c3QgdGhpcyBmb2xkZXI=",
      ),
    ).toEqual({
      id: "",
      state: "blocked",
      detail: "permission:dHJ1c3QgdGhpcyBmb2xkZXI=",
      message: "trust this folder",
    });
    expect(parseProgramStatus("state=done:app=claude-code")).toEqual({
      id: "",
      state: "done",
      detail: ":",
      message: null,
    });
  });

  it("skips malformed pairs and unknown keys, and lets the last value win", () => {
    expect(
      parseProgramStatus("state=idle: state = working :nonsense:=x:future=1:progress=4"),
    ).toMatchObject({ id: "", state: "working" });
  });

  it.each([
    ["no state", "app=claude-code"],
    ["unknown state", "state=sleeping"],
    ["inherited object keys", "state=constructor"],
    ["bad id", "state=done:id=a//b"],
    ["an id with forbidden characters", "state=clear:id=bad!"],
    ["long id segment", `state=done:id=${"a".repeat(33)}`],
    ["too many id levels", `state=done:id=${Array(9).fill("a").join("/")}`],
    ["text that is not base64", "state=done:msg=a"],
    ["a control character in the text", `state=done:msg=${btoa("a\nb")}`],
    ["text that is not UTF-8", `state=done:title=${btoa("\xff\xfe")}`],
    ["a long key", `state=done:${"k".repeat(17)}=1`],
    ["a long message", `state=done:msg=${"QUFB".repeat(684)}`],
    ["a message over 2048 bytes", `state=done:msg=${"QUFB".repeat(683)}`],
    ["an oversized report", `state=done:x=${"a".repeat(5000)}`],
  ])("discards a report with %s", (_name, payload) => {
    expect(parseProgramStatus(payload)).toBeNull();
  });

  it("recognises the feature query only", () => {
    expect(isProgramStatusQuery("?")).toBe(true);
    expect(isProgramStatusQuery("?:states=idle")).toBe(false);
    expect(isProgramStatusQuery("state=idle")).toBe(false);
  });
});

const raised = (reason: AttentionReason) => ({ waiting: reason, news: reason });

describe("createProgramStatus", () => {
  it("does not bring back what the user has already seen", () => {
    const status = createProgramStatus();
    status.report("state=done:id=a");
    status.markSeen();
    expect(status.report("state=blocked:id=b")).toEqual(raised("blocked"));
    expect(status.report("state=clear:id=b")).toEqual({
      waiting: null,
      news: null,
    });
    expect(status.report("state=done:id=a")).toBeNull();
  });

  it("signals once when a program starts waiting and when it stops", () => {
    const status = createProgramStatus();
    expect(status.report("state=working")).toBeNull();
    expect(status.report("state=blocked")).toEqual(raised("blocked"));
    expect(status.report("state=blocked")).toBeNull();
    expect(status.report("state=working")).toEqual({ waiting: null, news: null });
    expect(status.report("state=done")).toEqual(raised("finished"));
    expect(status.report("state=idle")).toEqual({ waiting: null, news: null });
    expect(status.report("state=error")).toEqual(raised("failed"));
  });

  it("signals again when the program asks for something else", () => {
    const status = createProgramStatus();
    status.report(`state=blocked:msg=${btoa("first")}`);
    expect(status.report(`state=blocked:msg=${btoa("second")}`)).toEqual(raised("blocked"));
  });

  it("signals every finished turn", () => {
    const status = createProgramStatus();
    expect(status.report("state=done")).toEqual(raised("finished"));
    expect(status.report("state=working")).toEqual({ waiting: null, news: null });
    expect(status.report("state=done")).toEqual(raised("finished"));
  });

  it("keeps waiting while another part of the program is blocked", () => {
    const status = createProgramStatus();
    expect(status.report("state=blocked:id=eu/west")).toEqual(raised("blocked"));
    expect(status.report("state=done")).toEqual({
      waiting: "blocked",
      news: "finished",
    });
    expect(status.report("state=clear:id=eu")).toEqual({
      waiting: "finished",
      news: null,
    });
    expect(status.report("state=clear")).toEqual({ waiting: null, news: null });
  });

  it("does not clear a sibling whose name starts the same", () => {
    const status = createProgramStatus();
    status.report("state=blocked:id=build2");
    expect(status.report("state=clear:id=build")).toBeNull();
  });

  it("drops running states at the next prompt but keeps results", () => {
    const status = createProgramStatus();
    status.report("state=blocked");
    expect(status.programEnded()).toEqual({ waiting: null, news: null });
    status.report("state=done");
    expect(status.programEnded()).toBeNull();
  });

  it("keeps a bounded number of records", () => {
    const status = createProgramStatus();
    status.report("state=blocked:id=first");
    for (let n = 0; n < 300; n += 1) status.report(`state=working:id=w${n}`);
    expect(status.size()).toBe(256);
    expect(status.report("state=idle")).toBeNull();
  });
});

describe("program activity", () => {
  const encode = (text: string) =>
    btoa(String.fromCharCode(...new TextEncoder().encode(text)));

  it("prefers a question over other work and forgets it once answered", () => {
    const status = createProgramStatus();
    status.report("state=working:id=a");
    expect(status.activity()).toMatchObject({ state: "working", message: null });
    status.report(`state=blocked:id=b:msg=${encode("Dosya silinsin mi?")}`);
    status.markSeen();
    expect(status.activity()).toMatchObject({
      state: "blocked",
      message: "Dosya silinsin mi?",
    });
    status.report("state=working:id=b");
    expect(status.activity()?.state).toBe("working");
    status.report("state=done:id=a");
    status.report(`state=done:id=b:msg=${encode("Silindi")}`);
    status.markSeen();
    expect(status.activity()).toMatchObject({
      state: "finished",
      message: "Silindi",
    });
  });

  it("tells since when, and a new question starts anew", () => {
    vi.useFakeTimers({ now: 1000 });
    const status = createProgramStatus();
    const since = () => status.activity()?.since;
    status.report("state=working");
    vi.setSystemTime(2000);
    status.report(`state=working:msg=${encode("Reading")}`);
    expect(since()).toBe(1000);
    status.report(`state=blocked:msg=${encode("A?")}`);
    vi.setSystemTime(3000);
    status.report(`state=blocked:msg=${encode("A?")}`);
    status.markSeen();
    expect(status.wait()).toEqual({ reason: "blocked", since: 2000 });
    status.report(`state=blocked:msg=${encode("B?")}`);
    expect(status.wait()).toEqual({ reason: "blocked", since: 3000 });
    vi.setSystemTime(4000);
    status.report("state=done");
    expect(status.wait()).toEqual({ reason: "finished", since: 4000 });
    status.markSeen();
    expect(status.wait()).toBeNull();
    expect(since()).toBe(4000);
  });

  it("shortens a message and drops marks that reorder text", () => {
    const status = createProgramStatus();
    status.report(`state=blocked:msg=${encode("\u202Eabc" + "x".repeat(400))}`);
    const message = status.activity()?.message;
    expect(message).toHaveLength(200);
    expect(message).toMatch(/^abc/);
  });

  it("ends with the program", () => {
    const status = createProgramStatus();
    status.report("state=working");
    status.programEnded();
    expect(status.activity()).toBeNull();
  });

  it("is not that of a program which ended before, once its result was seen", () => {
    const status = createProgramStatus();
    status.report(`state=error:msg=${encode("No space left")}`);
    status.programEnded();
    expect(status.activity()?.message).toBe("No space left");
    expect(status.wait()?.reason).toBe("failed");
    status.markSeen();
    expect(status.activity()).toBeNull();
    status.report("state=done");
    status.markSeen();
    expect(status.activity()?.state).toBe("finished");
    status.programEnded();
    expect(status.activity()).toBeNull();
  });

  it("tells the same result again when it is of the next program", () => {
    vi.useFakeTimers({ now: 1000 });
    const status = createProgramStatus();
    status.report("state=done");
    status.programEnded();
    vi.setSystemTime(2000);
    expect(status.report("state=done")).toEqual({
      waiting: "finished",
      news: "finished",
    });
    expect(status.wait()?.since).toBe(2000);
    vi.useRealTimers();
  });

  it("does not wait for the user with one part done while another goes on", () => {
    vi.useFakeTimers({ now: 1000 });
    const status = createProgramStatus();
    status.report("state=working:id=main");
    status.report("state=done:id=main/helper");
    expect(status.wait()).toBeNull();
    vi.setSystemTime(2000);
    status.report("state=error:id=main/other");
    expect(status.wait()).toEqual({ reason: "failed", since: 2000 });
    status.report("state=clear:id=main/other");
    status.report("state=idle:id=main");
    expect(status.wait()).toEqual({ reason: "finished", since: 1000 });
  });
});

describe("a program that somebody else observes", () => {
  it("has news when its work ends, but not when it is quiet from the start", () => {
    const status = createProgramStatus();
    expect(status.observe("idle", 5)).toBeNull();
    expect(status.activity()).toEqual({ state: "idle", message: null, since: 5 });
    status.observe("working", 10);
    status.observe("working", 11);
    expect(status.activity()?.since).toBe(10);
    expect(status.observe("idle", 20)).toEqual(raised("finished"));
    expect(status.observe("idle", 20)).toBeNull();
    expect(status.wait()).toEqual({ reason: "finished", since: 20 });
    expect(status.observe("blocked", 30)).toEqual(raised("blocked"));
    // The user turned the question down.
    expect(status.observe("idle", 40)).toEqual({ waiting: null, news: null });
    expect(status.activity()?.state).toBe("idle");
  });

  it("counts for more once it reports itself, until it ends", () => {
    const status = createProgramStatus();
    status.observe("working");
    status.report("state=done");
    expect(status.activity()?.state).toBe("finished");
    expect(status.observe("working")).toBeNull();
    expect(status.activity()?.state).toBe("finished");
    status.programEnded();
    status.observe("working");
    expect(status.activity()?.state).toBe("working");
    status.observe(null);
    expect(status.activity()?.state).toBe("finished");
  });

  it("has news for a question and for a turn that nobody saw begin", () => {
    const status = createProgramStatus();
    status.observe("blocked", 10);
    status.markSeen();
    expect(status.observe("blocked", 10)).toBeNull();
    // Answered between two looks, and it asks the next thing.
    expect(status.observe("blocked", 20)).toEqual(raised("blocked"));
    expect(status.wait()?.since).toBe(20);

    status.observe("idle", 30);
    expect(status.observe("idle", 30)).toBeNull();
    // It has worked since then, but not for long.
    expect(status.observe("idle", 40)).toEqual(raised("finished"));
    status.markSeen();
    expect(status.observe("idle", 40)).toBeNull();
    expect(status.observe("idle", 50)).toEqual(raised("finished"));
  });

  it("never waits since a time that is yet to come", () => {
    const status = createProgramStatus();
    status.observe("blocked", Date.now() + 60_000);
    expect(status.wait()?.since).toBeLessThanOrEqual(Date.now());
  });
});
