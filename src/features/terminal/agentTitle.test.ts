import { describe, expect, it } from "vitest";
import { agentTitle, stripTitleDecoration } from "./agentTitle";

describe("agentTitle", () => {
  it("names the program and what it works on", () => {
    expect(agentTitle("Claude Code", "✳ İade akışı")).toBe("Claude · İade akışı");
    expect(agentTitle("Claude Code", "⠐ İade akışı")).toBe("Claude · İade akışı");
    expect(agentTitle("Codex", "Fix login")).toBe("Codex · Fix login");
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

  it("removes only leading marks", () => {
    expect(stripTitleDecoration("⠂ a ✳ b")).toBe("a ✳ b");
  });
});
