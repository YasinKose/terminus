import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  resetClaudeResumeForTests,
  setClaudeApi,
} from "@/features/claude/resume";
import {
  createTerminalLeaf,
  type SplitContainer,
} from "@/features/panes/model";
import {
  useSessionMemory,
  type JiraLink,
} from "@/features/sessions/sessionMemory";
import { useSettingsStore } from "@/features/settings/settingsStore";
import { resetDefaultTerminalRuntimeRegistryForTests } from "@/features/terminal/runtime";
import { useUiStore } from "@/features/ui/uiStore";
import { useWorkspaceStore } from "@/features/workspaces/workspaceStore";
import type { WorkspaceView } from "@/lib/tauri/contracts";
import type { JiraContext, JiraRef } from "@/lib/tauri/jira";
import { fakeClaudeApi } from "@/test/claudeApi";
import {
  fakeJiraApi,
  jiraContext,
  jiraError,
  OTHER_SITE,
  SITE,
} from "@/test/jiraApi";
import { stubTerminal } from "@/test/terminalRuntime";
import { resetJiraStoreForTests, setJiraApi } from "./jiraStore";
import { LinkDialog } from "./LinkDialog";
import { resetFoundKeysForTests } from "./useFoundKeys";

const CLAUDE = "0b9d6a52-6c1e-4a53-9d0a-0f0c6f4f1a01";

const workspaceWith = (...names: Record<string, string>[]): WorkspaceView => {
  const leaves = names.flatMap((byId) =>
    Object.entries(byId).map(([id, titleOverride]) =>
      createTerminalLeaf(id, { titleOverride }),
    ),
  );
  const root: SplitContainer = {
    type: "split",
    id: "s",
    direction: "row",
    children: leaves,
    sizes: leaves.map(() => 100 / leaves.length),
  };
  return {
    id: "w",
    projectId: "p",
    name: "Main",
    position: 0,
    rootJson: JSON.stringify(root),
    activePaneId: "t",
    initialized: true,
  } as WorkspaceView;
};
const BOTH = workspaceWith({ t: "Refunds", other: "Old terminal" });

let api: ReturnType<typeof fakeJiraApi>;
let said: Record<string, number>;
const terminalFocus = vi.fn();
const linkIssue = vi.fn(useSessionMemory.getState().linkIssue);
const memoryAtStart = useSessionMemory.getState();

beforeEach(() => {
  api = fakeJiraApi();
  setJiraApi(api);
  said = { "ABC-1": 12, "ABC-2": 1 };
  setClaudeApi(fakeClaudeApi({ countKeys: async () => said }));
  terminalFocus.mockReset();
  stubTerminal("t", terminalFocus);
  linkIssue.mockClear();
  useSessionMemory.setState({ linkIssue, entries: { t: { claude: CLAUDE } } });
  useSettingsStore.setState({ jiraProjects: { site: SITE, codes: ["ABC"] } });
  useWorkspaceStore.setState({ workspaces: [BOTH] });
  useUiStore.setState({ linking: { sessionId: "t" } });
});
afterEach(async () => {
  cleanup();
  // The keyboard goes back a moment after the window is gone.
  await new Promise((resolve) => setTimeout(resolve));
  resetDefaultTerminalRuntimeRegistryForTests();
  resetClaudeResumeForTests();
  resetFoundKeysForTests();
  resetJiraStoreForTests();
  useSessionMemory.setState(memoryAtStart, true);
  useSettingsStore.setState(useSettingsStore.getInitialState());
  useWorkspaceStore.setState({ workspaces: [] });
  useUiStore.setState(useUiStore.getInitialState());
});

const show = async (workspaces = [BOTH]) => {
  const result = render(<LinkDialog workspaces={workspaces} />);
  await act(async () => undefined);
  return result;
};
/** Answers when the test says so. */
function later<T>() {
  let resolve = (_value: T) => {};
  let reject = (_error: unknown) => {};
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}
const dialog = () => screen.queryByRole("dialog");
const row = (key: string) => screen.getByRole("radio", { name: new RegExp(key) });
const field = () => screen.getByRole("textbox", { name: "Another number" });
const linkButton = () => screen.getByRole("button", { name: "Link" });
const press = (key: string) => userEvent.keyboard(`{${key}}`);
const titled = (key: string): JiraLink => ({
  site: SITE,
  key,
  title: `Title of ${key}`,
});

describe("the window that links a terminal to an issue", () => {
  it("offers what comes up most, and waits for its title", async () => {
    said = Object.fromEntries(
      [7, 6, 5, 4, 3, 2].map((times, index) => [`ABC-${index + 1}`, times]),
    );
    const titles = later<JiraRef[]>();
    api.titles.mockReturnValueOnce(titles.promise);
    await show();
    expect(dialog()).toHaveAccessibleName("Link this terminal to a Jira issue");
    expect(screen.getAllByRole("radio")).toHaveLength(5);
    expect(row("ABC-1")).toBeChecked();
    expect(row("ABC-1")).toHaveFocus();
    expect(row("ABC-1")).toHaveAccessibleName(/7 times/);
    expect(row("ABC-1")).toHaveAccessibleName(/Reading its title/);
    expect(api.titles).toHaveBeenCalledExactlyOnceWith(
      jiraContext(),
      ["ABC-1", "ABC-2", "ABC-3", "ABC-4", "ABC-5"],
      expect.any(Number),
    );

    await act(async () =>
      titles.resolve([{ key: "ABC-1", title: "Refund twice" }]),
    );
    expect(row("ABC-1")).toHaveAccessibleName(/Refund twice/);
    expect(screen.queryByText("Reading its title…")).toBeNull();
    expect(linkIssue).not.toHaveBeenCalled();
  });

  // Jira takes some seconds, and the user knows by the number what is meant.
  describe("before the titles are there", () => {
    let titles: ReturnType<typeof later<JiraRef[]>>;
    beforeEach(() => {
      titles = later<JiraRef[]>();
      api.titles.mockReturnValueOnce(titles.promise);
    });
    const answer = (...keys: string[]) =>
      act(async () => titles.resolve(keys.map(titled)));

    it.each([
      ["the button", () => userEvent.click(linkButton())],
      ["Enter", () => press("Enter")],
    ])("links the chosen one with %s, once it has its title", async (_by, go) => {
      await show();
      await userEvent.click(row("ABC-2"));
      expect(linkButton()).toBeEnabled();
      await go();
      expect(linkIssue).not.toHaveBeenCalled();
      expect(linkButton()).toHaveAttribute("aria-busy", "true");

      await answer("ABC-1", "ABC-2");
      expect(linkIssue).toHaveBeenCalledExactlyOnceWith(
        "t",
        titled("ABC-2"),
        null,
      );
      expect(dialog()).toBeNull();
    });

    it("can be asked even before it is known whose Jira it is", async () => {
      const check = later<JiraContext>();
      api.check.mockReturnValueOnce(check.promise);
      await show();
      await userEvent.click(row("ABC-2"));
      await press("Enter");
      await act(async () => check.resolve(jiraContext()));
      await answer("ABC-1", "ABC-2");
      expect(linkIssue.mock.lastCall![1]).toEqual(titled("ABC-2"));
    });

    it("links nothing when another one is chosen meanwhile", async () => {
      await show();
      await press("Enter");
      expect(linkButton()).toHaveAttribute("aria-busy", "true");
      await userEvent.click(row("ABC-2"));
      expect(linkButton()).not.toHaveAttribute("aria-busy", "true");
      await answer("ABC-1", "ABC-2");
      expect(linkIssue).not.toHaveBeenCalled();
      expect(dialog()).not.toBeNull();
    });

    it("links no other one when Jira does not have it", async () => {
      await show();
      await press("Enter");
      expect(linkButton()).toHaveAttribute("aria-busy", "true");
      await answer("ABC-2");
      expect(linkButton()).not.toHaveAttribute("aria-busy");
      expect(row("ABC-1")).toBeDisabled();
      expect(row("ABC-2")).toBeChecked();
      expect(linkIssue).not.toHaveBeenCalled();
      expect(dialog()).not.toBeNull();
    });

    it("links nothing after Escape", async () => {
      await show();
      await press("Enter");
      expect(linkButton()).toHaveAttribute("aria-busy", "true");
      await press("Escape");
      await answer("ABC-1", "ABC-2");
      expect(linkIssue).not.toHaveBeenCalled();
    });

    it("links nothing when the terminal is gone", async () => {
      const { rerender } = await show();
      await press("Enter");
      expect(linkButton()).toHaveAttribute("aria-busy", "true");
      rerender(<LinkDialog workspaces={[workspaceWith({ other: "x" })]} />);
      await answer("ABC-1", "ABC-2");
      expect(linkIssue).not.toHaveBeenCalled();
    });

    it("takes it from no terminal that got it meanwhile", async () => {
      await show();
      await press("Enter");
      act(() =>
        useSessionMemory.setState((state) => ({
          entries: { ...state.entries, other: { jira: titled("ABC-1") } },
        })),
      );
      await answer("ABC-1", "ABC-2");
      expect(useSessionMemory.getState().entries.t.jira).toBeUndefined();
      expect(screen.getByRole("alert")).toHaveTextContent(/Not linked/);
      expect(screen.getByRole("button", { name: "Move here" })).toBeEnabled();
    });
  });

  it("chooses the issue that the button has named", async () => {
    // What comes up most can be another one by now, and this one can be gone.
    said = { "ABC-1": 12, "ABC-2": 4, "ABC-3": 3, "ABC-4": 2, "ABC-5": 1 };
    useUiStore.setState({ linking: { sessionId: "t", key: "ABC-9" } });
    await show();
    expect(screen.getAllByRole("radio")).toHaveLength(5);
    expect(row("ABC-9")).toBeChecked();
    expect(row("ABC-9")).toHaveFocus();
    await press("Enter");
    expect(linkIssue).toHaveBeenCalledExactlyOnceWith("t", titled("ABC-9"), null);
  });

  it("links the terminal, and gives it the keyboard back", async () => {
    await show();
    await userEvent.click(linkButton());
    expect(linkIssue).toHaveBeenCalledExactlyOnceWith("t", titled("ABC-1"), null);
    expect(useSessionMemory.getState().entries.t.jira).toEqual(titled("ABC-1"));
    expect(dialog()).toBeNull();
    expect(useUiStore.getState().linking).toBeNull();
    await waitFor(() => expect(terminalFocus).toHaveBeenCalled());
    // Nothing is left to end.
    expect(api.cancel).not.toHaveBeenCalled();
  });

  it("chooses only what Jira has", async () => {
    api.titles.mockResolvedValueOnce([{ key: "ABC-2", title: "Slow list" }]);
    await show();
    expect(row("ABC-1")).toBeDisabled();
    expect(row("ABC-1")).toHaveAccessibleName(/Not found in Jira/);
    expect(row("ABC-2")).toBeChecked();
    expect(row("ABC-2")).toHaveFocus();
    await press("Enter");
    expect(linkIssue.mock.lastCall![1].key).toBe("ABC-2");
  });

  it("goes by the keyboard: arrows choose, Enter links, once", async () => {
    await show();
    await press("ArrowDown");
    expect(row("ABC-2")).toBeChecked();
    fireEvent.keyDown(row("ABC-2"), { key: "Enter", code: "Enter" });
    expect(linkIssue).toHaveBeenCalledExactlyOnceWith("t", titled("ABC-2"), null);
    // It is still held down, and the terminal has the keyboard by now.
    const goesOn = fireEvent.keyDown(document.body, {
      key: "Enter",
      code: "Enter",
      repeat: true,
    });
    expect(goesOn).toBe(false);
    fireEvent.keyUp(document.body, { key: "Enter", code: "Enter" });
  });

  it("does nothing with an Enter that was held down before", async () => {
    await show();
    fireEvent.keyDown(row("ABC-1"), { key: "Enter", code: "Enter", repeat: true });
    expect(linkIssue).not.toHaveBeenCalled();
    expect(dialog()).not.toBeNull();
    fireEvent.keyUp(document.body, { key: "Enter", code: "Enter" });
  });

  it("leaves the keys of an input method alone", async () => {
    await show();
    // As WebKit tells it.
    fireEvent.keyDown(field(), { key: "Enter", code: "Enter", keyCode: 229 });
    expect(linkIssue).not.toHaveBeenCalled();
    fireEvent.keyDown(field(), { key: "Escape", code: "Escape", keyCode: 229 });
    expect(dialog()).not.toBeNull();
  });

  it("changes nothing with Escape", async () => {
    await show();
    await press("Escape");
    expect(dialog()).toBeNull();
    expect(linkIssue).not.toHaveBeenCalled();
    await waitFor(() => expect(terminalFocus).toHaveBeenCalled());
  });

  describe("another number", () => {
    it("is read with Enter, and linked with the next one", async () => {
      await show();
      await userEvent.type(field(), " abc-7");
      // It is not known what it is, and the one above is not meant any more.
      expect(linkButton()).toBeDisabled();
      expect(row("ABC-1")).not.toBeChecked();
      await press("Enter");
      expect(api.titles).toHaveBeenLastCalledWith(
        jiraContext(),
        ["ABC-7"],
        expect.any(Number),
      );
      expect(await screen.findByText("Title of ABC-7")).toBeInTheDocument();
      expect(linkIssue).not.toHaveBeenCalled();
      expect(field()).toHaveFocus();
      await press("Enter");
      expect(linkIssue).toHaveBeenCalledExactlyOnceWith(
        "t",
        titled("ABC-7"),
        null,
      );
    });

    it("tells of Enter only who needs the field", async () => {
      await show();
      // Else it looks as if one of the list had to be typed as well.
      expect(field()).not.toHaveAccessibleDescription();
      await userEvent.type(field(), "abc-7");
      expect(field()).toHaveAccessibleDescription(/Enter/);
      cleanup();
      said = {};
      await show();
      expect(field()).toHaveAccessibleDescription(/Enter/);
    });

    it("can be typed on a Turkish keyboard", async () => {
      await show();
      await userEvent.type(field(), "WİN-3{Enter}");
      expect(await screen.findByText("Title of WIN-3")).toBeInTheDocument();
    });

    it("is tried again with Enter after a failure", async () => {
      api.titles.mockRejectedValueOnce(jiraError("JIRA_RESPONSE"));
      await show();
      expect(screen.getByRole("alert")).toBeVisible();
      api.titles.mockRejectedValueOnce(jiraError("JIRA_RESPONSE"));
      await userEvent.type(field(), "ABC-7{Enter}");
      expect(await screen.findByRole("alert")).toBeVisible();
      await press("Enter");
      expect(await screen.findByText("Title of ABC-7")).toBeInTheDocument();
      expect(screen.queryByRole("alert")).toBeNull();
      expect(linkIssue).not.toHaveBeenCalled();
    });

    it("asks nothing for what is no number of an issue", async () => {
      await show();
      api.titles.mockClear();
      await userEvent.type(field(), "hello{Enter}");
      expect(screen.getByText(/This is not the number of an issue/)).toBeVisible();
      expect(field()).toBeInvalid();
      expect(api.titles).not.toHaveBeenCalled();
      await userEvent.type(field(), "-1");
      expect(screen.queryByText(/This is not the number/)).toBeNull();
    });

    it("says when Jira does not have it", async () => {
      await show();
      api.titles.mockResolvedValueOnce([]);
      await userEvent.type(field(), "ABC-404{Enter}");
      expect(await screen.findByText(/Not found in Jira/)).toBeVisible();
      expect(linkButton()).toBeDisabled();
      // One of those above is meant again.
      await userEvent.click(row("ABC-2"));
      expect(field()).toHaveValue("");
      await userEvent.click(linkButton());
      expect(linkIssue.mock.lastCall![1].key).toBe("ABC-2");
    });

    it("can be typed while the others are still read, which all get titles", async () => {
      const first = later<JiraRef[]>();
      api.titles.mockReturnValueOnce(first.promise);
      await show();
      await userEvent.type(field(), "XYZ-7{Enter}");
      expect(api.titles).toHaveBeenLastCalledWith(
        jiraContext(),
        ["XYZ-7", "ABC-1", "ABC-2"],
        expect.any(Number),
      );
      expect(await screen.findByText("Title of XYZ-7")).toBeInTheDocument();
      expect(row("ABC-1")).toHaveAccessibleName(/Title of ABC-1/);
      // The first request was ended.
      await act(async () => first.reject(jiraError("JIRA_CANCELLED")));
      expect(screen.queryByRole("alert")).toBeNull();
    });

    it("has the keyboard when nothing comes up in the terminal", async () => {
      said = {};
      await show();
      expect(screen.queryAllByRole("radio")).toHaveLength(0);
      expect(field()).toHaveFocus();
      expect(api.titles).not.toHaveBeenCalled();
      expect(linkButton()).toBeDisabled();
    });
  });

  describe("an issue that has a terminal", () => {
    const ownedBy = (id: string) =>
      useSessionMemory.setState((state) => ({
        entries: { ...state.entries, [id]: { jira: titled("ABC-1") } },
      }));

    it("is moved here only by a button that says so", async () => {
      ownedBy("other");
      await show();
      expect(screen.getByText(/“Old terminal”/)).toBeVisible();
      expect(screen.queryByRole("button", { name: "Link" })).toBeNull();
      // Enter moves it from here too.
      expect(row("ABC-1")).toHaveAccessibleDescription(/“Old terminal”/);
      expect(row("ABC-2")).not.toHaveAccessibleDescription();
      await userEvent.click(screen.getByRole("button", { name: "Move here" }));
      expect(linkIssue).toHaveBeenCalledExactlyOnceWith(
        "t",
        titled("ABC-1"),
        "other",
      );
      const { entries } = useSessionMemory.getState();
      expect(entries.t.jira?.key).toBe("ABC-1");
      expect(entries.other?.jira).toBeUndefined();
    });

    it("says so before its title is there", async () => {
      ownedBy("other");
      api.titles.mockReturnValueOnce(later<JiraRef[]>().promise);
      await show();
      expect(screen.getByText(/“Old terminal”/)).toBeVisible();
      expect(screen.getByRole("button", { name: "Move here" })).toBeEnabled();
    });

    it("is taken from nobody unseen", async () => {
      await show();
      act(() => {
        ownedBy("other");
        // Before the window could say so.
        linkButton().click();
      });
      expect(linkIssue).toHaveReturnedWith(false);
      expect(useSessionMemory.getState().entries.t.jira).toBeUndefined();
      expect(dialog()).not.toBeNull();
      expect(screen.getByRole("alert")).toHaveTextContent(/Not linked/);
      expect(screen.getByText(/“Old terminal”/)).toBeVisible();
      expect(screen.getByRole("button", { name: "Move here" })).toBeEnabled();
      // It says nothing about the other ones.
      await userEvent.click(row("ABC-2"));
      expect(screen.queryByRole("alert")).toBeNull();
      expect(linkButton()).toBeEnabled();
    });
  });

  it("says which link it replaces, and does not offer that one", async () => {
    useSessionMemory.setState({
      entries: { t: { claude: CLAUDE, jira: titled("ABC-1") } },
    });
    await show();
    expect(screen.getAllByRole("radio")).toHaveLength(1);
    expect(screen.getByText(/link to ABC-1/)).toBeVisible();
    await userEvent.click(linkButton());
    expect(useSessionMemory.getState().entries.t.jira).toEqual(titled("ABC-2"));
  });

  it("offers nothing of a Jira that the user is not logged in to", async () => {
    const elsewhere = jiraContext(1, OTHER_SITE);
    api.check.mockResolvedValue(elsewhere);
    useUiStore.setState({ linking: { sessionId: "t", key: "ABC-1" } });
    await show();
    expect(screen.queryAllByRole("radio")).toHaveLength(0);
    expect(screen.getByText(/another Jira/)).toHaveTextContent(
      new URL(SITE).host,
    );
    expect(api.titles).not.toHaveBeenCalled();
    expect(linkButton()).toBeDisabled();
    expect(field()).toHaveFocus();
    // The user can still say which one they mean there.
    await userEvent.type(field(), "ABC-2{Enter}");
    await screen.findByText("Title of ABC-2");
    await press("Enter");
    expect(linkIssue.mock.lastCall![1]).toEqual({
      site: OTHER_SITE,
      key: "ABC-2",
      title: "Title of ABC-2",
    });
  });

  describe("without an answer", () => {
    it.each([
      ["JIRA_AUTH", /not logged in/],
      ["JIRA_MISSING", /acli was not found/],
    ])("leads to Jira for %s", async (code, reason) => {
      const openJira = vi.fn();
      useUiStore.setState({ openJira });
      api.check.mockRejectedValue(jiraError(code));
      await show();
      expect(screen.getByRole("alert")).toHaveTextContent(reason);
      expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
      // What comes up in the terminal is known without it.
      expect(row("ABC-1")).toBeInTheDocument();
      await userEvent.click(screen.getByRole("button", { name: "Open Jira" }));
      expect(openJira).toHaveBeenCalledExactlyOnceWith();
      expect(dialog()).toBeNull();
    });

    it("leaves the keyboard to Jira", async () => {
      api.check.mockRejectedValue(jiraError("JIRA_AUTH"));
      await show();
      await userEvent.click(screen.getByRole("button", { name: "Open Jira" }));
      expect(useUiStore.getState().jira).toEqual({});
      await new Promise((resolve) => setTimeout(resolve, 5));
      expect(terminalFocus).not.toHaveBeenCalled();
    });

    it("tries again, from the start", async () => {
      api.titles.mockRejectedValueOnce(jiraError("JIRA_CONTEXT"));
      await show();
      expect(screen.getByRole("alert")).toHaveTextContent("acli said");
      expect(screen.queryByText("Reading its title…")).toBeNull();
      api.check.mockResolvedValue(jiraContext(2));
      await userEvent.click(screen.getByRole("button", { name: "Retry" }));
      expect(await screen.findByText("Title of ABC-1")).toBeInTheDocument();
      expect(screen.queryByRole("alert")).toBeNull();
      expect(api.titles.mock.lastCall![0]).toEqual(jiraContext(2));
      expect(linkIssue).not.toHaveBeenCalled();
    });

    it("tries again for the one that is to be linked", async () => {
      api.titles.mockRejectedValueOnce(jiraError("JIRA_CONTEXT"));
      await show();
      await userEvent.click(row("ABC-2"));
      await userEvent.click(linkButton());
      await waitFor(() => expect(dialog()).toBeNull());
      expect(api.check).toHaveBeenCalledTimes(2);
      expect(linkIssue.mock.lastCall![1]).toEqual(titled("ABC-2"));
    });

    it("links nothing later when it fails again", async () => {
      api.titles
        .mockRejectedValueOnce(jiraError("JIRA_CONTEXT"))
        .mockRejectedValueOnce(jiraError("JIRA_CONTEXT"));
      await show();
      await userEvent.click(linkButton());
      expect(await screen.findByRole("alert")).toBeInTheDocument();
      await userEvent.click(screen.getByRole("button", { name: "Retry" }));
      expect(await screen.findByText("Title of ABC-1")).toBeInTheDocument();
      expect(linkIssue).not.toHaveBeenCalled();
    });
  });

  it("ends its requests when it closes, and hears no late answer", async () => {
    const check = later<JiraContext>();
    api.check.mockReturnValueOnce(check.promise);
    await show();
    const number = api.check.mock.lastCall![0];
    await press("Escape");
    expect(api.cancel).toHaveBeenCalledExactlyOnceWith(number);
    await act(async () => check.resolve(jiraContext()));
    expect(api.titles).not.toHaveBeenCalled();
  });

  it("goes with its terminal", async () => {
    const { rerender } = await show();
    expect(dialog()).not.toBeNull();
    await act(async () =>
      rerender(<LinkDialog workspaces={[workspaceWith({ other: "x" })]} />),
    );
    expect(dialog()).toBeNull();
    expect(linkIssue).not.toHaveBeenCalled();
  });

  it("begins anew for another terminal", async () => {
    await show();
    await userEvent.type(field(), "hello");
    await press("Escape");
    act(() => useUiStore.getState().setLinking({ sessionId: "other" }));
    await act(async () => undefined);
    expect(field()).toHaveValue("");
    // Nothing comes up in that one.
    expect(screen.queryAllByRole("radio")).toHaveLength(0);
  });
});
