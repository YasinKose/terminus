import { beforeEach, describe, expect, it, vi } from "vitest";
import { tauriJiraApi } from "./jira";

const invokeMock = vi.fn();

vi.mock("@tauri-apps/api/core", () => ({
  invoke: (...args: unknown[]) => invokeMock(...args),
}));

const context = { site: "https://example.atlassian.net", generation: 1 };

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
});
