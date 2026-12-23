import { afterEach, describe, expect, it, vi } from "vitest";
import { agentTitle, stripTitleDecoration } from "./agentTitle";

describe("agentTitle", () => {
  afterEach(() => vi.restoreAllMocks());

  it("names the program and what it works on", () => {
    expect(agentTitle("Claude Code", "✳ İade akışı")).toBe("Claude · İade akışı");
    expect(agentTitle("Claude Code", "⠐ İade akışı")).toBe("Claude · İade akışı");
    expect(agentTitle("Codex", "Fix login")).toBe("Codex · Fix login");
    expect(agentTitle("Codex", "Fix: C: drive")).toBe("Codex · Fix: C: drive");
  });

  it.each([
    null,
    "",
    "✳ Claude Code",
    "claude --resume abc",
    "/opt/homebrew/bin/claude",
    "~/Development/shop",
    "me@mac: ~/shop",
    "✳",
  ])("shows only the program for the title %j", (title) => {
    expect(agentTitle("Claude Code", title)).toBe("Claude Code");
  });

  it.each([
    "C:\\Windows\\System32\\cmd.exe - claude",
    "Administrator: C:\\WINDOWS\\system32\\cmd.exe",
    "Windows PowerShell",
  ])("takes %j for a name of the shell on Windows only", (title) => {
    const system = vi.spyOn(navigator, "userAgent", "get");
    system.mockReturnValue("Windows NT");
    expect(agentTitle("Claude Code", title)).toBe("Claude Code");
    system.mockReturnValue("Macintosh");
    expect(agentTitle("Claude Code", title)).toBe(`Claude · ${title}`);
  });

  it("removes only leading marks", () => {
    expect(stripTitleDecoration("⠂ a ✳ b")).toBe("a ✳ b");
  });
});
