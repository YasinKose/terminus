import { describe, expect, it } from "vitest";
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
    });
    expect(parseProgramStatus("state=done:app=claude-code")).toEqual({
      id: "",
      state: "done",
      detail: ":",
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
