import { beforeEach, describe, expect, it, vi } from "vitest";
import { tauriJiraApi } from "./jira";

const invokeMock = vi.fn();

vi.mock("@tauri-apps/api/core", () => ({
  invoke: (...args: unknown[]) => invokeMock(...args),
}));

const context = { site: "https://example.atlassian.net", generation: 1, account: 0 };

describe("tauriJiraApi", () => {
  beforeEach(() => {
    invokeMock.mockReset();
    invokeMock.mockResolvedValue(undefined);
  });

  it("gives every read a number, and the account that it is for", async () => {
    await tauriJiraApi.check(1);
    expect(invokeMock).toHaveBeenLastCalledWith("jira_check", { number: 1 });

    await tauriJiraApi.list(context, "team", true, 2);
    expect(invokeMock).toHaveBeenLastCalledWith("jira_list", {
      context,
      tab: "team",
      force: true,
      number: 2,
    });

    await tauriJiraApi.issue(context, "ABC-1", 3);
    expect(invokeMock).toHaveBeenLastCalledWith("jira_issue", {
      context,
      key: "ABC-1",
      number: 3,
    });

    await tauriJiraApi.cancel(3);
    expect(invokeMock).toHaveBeenLastCalledWith("jira_cancel", { through: 3 });
  });

  it("asks for the statuses, and changes one by its name", async () => {
    await tauriJiraApi.statuses(context, "ABC-1", 4);
    expect(invokeMock).toHaveBeenLastCalledWith("jira_statuses", {
      context,
      key: "ABC-1",
      number: 4,
    });

    const done = { name: "Done", category: "done" };
    invokeMock.mockResolvedValue(done);
    const moved = tauriJiraApi.move(context, "ABC-1", "Done", 5);
    await expect(moved).resolves.toEqual(done);
    expect(invokeMock).toHaveBeenLastCalledWith("jira_move", {
      context,
      key: "ABC-1",
      status: "Done",
      number: 5,
    });
  });

  it("starts Claude in a terminal and gives the id of its session", async () => {
    invokeMock.mockResolvedValue("0b9d6a52-6c1e-4a53-9d0a-0f0c6f4f1a01");
    const started = tauriJiraApi.start("terminal", "project", "ABC-1", "Text");
    await expect(started).resolves.toBe("0b9d6a52-6c1e-4a53-9d0a-0f0c6f4f1a01");
    expect(invokeMock).toHaveBeenLastCalledWith("jira_start", {
      sessionId: "terminal",
      projectId: "project",
      key: "ABC-1",
      text: "Text",
    });
  });
});
