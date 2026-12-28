import { act, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { toast } from "sonner";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useOverlays } from "@/components/ui/overlay-mark";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { JiraIssue, JiraStatus } from "@/lib/tauri/jira";
import { openWebUrl } from "@/lib/tauri/links";
import {
  fakeJiraApi,
  jiraContext,
  jiraError,
  jiraIssue,
  jiraPage,
  SITE,
  STATUSES,
} from "@/test/jiraApi";
import { stubWorkspaceWidth } from "@/test/workspaceWidth";
import { JiraView } from "./JiraView";
import {
  resetJiraStoreForTests,
  setJiraApi,
  useJiraStore,
} from "./jiraStore";

vi.mock("@/lib/tauri/links", () => ({ openWebUrl: vi.fn() }));

const [OPEN, REVIEW] = STATUSES;

let api: ReturnType<typeof fakeJiraApi>;
const jira = () => useJiraStore.getState();
const onClose = vi.fn();

/** With ABC-1 open beside the others, or over them. */
async function show({ width = 1200 } = {}) {
  stubWorkspaceWidth(width);
  const user = userEvent.setup();
  const { unmount } = render(
    <TooltipProvider>
      <JiraView target={{ site: SITE, key: "ABC-1" }} onClose={onClose} />
    </TooltipProvider>,
  );
  await act(async () => undefined);
  return { user, unmount };
}

const settle = () => act(async () => undefined);
const detail = () => screen.queryByRole("complementary", { hidden: true });
const status = () =>
  screen.getByRole("button", { name: /^Status: /, hidden: true });
const menu = () => screen.queryByRole("dialog", { name: "Change status" });
const inMenu = (name: string | RegExp) =>
  within(menu()!).queryByRole("button", { name });
const choices = () =>
  within(menu()!)
    .getAllByRole("button")
    .map(({ textContent }) => textContent);
const change = () => inMenu(/^Chang/)!;
const isOff = (button: HTMLElement) =>
  button.matches(":disabled, [aria-disabled=true]");

/** An answer of Jira that comes when the test says so. */
function answersLater() {
  let resolve!: (status: JiraStatus) => void;
  let reject!: (error: unknown) => void;
  api.move.mockImplementationOnce(
    () =>
      new Promise((done, fail) => {
        resolve = done;
        reject = fail;
      }),
  );
  return {
    resolve: (found: JiraStatus) => act(async () => resolve(found)),
    reject: (error: unknown) => act(async () => reject(error)),
  };
}

const has = (found: JiraStatus) =>
  api.issue.mockImplementation(async (_context, key) =>
    jiraIssue(key, { status: found }),
  );

beforeEach(() => {
  resetJiraStoreForTests();
  api = fakeJiraApi();
  setJiraApi(api);
  onClose.mockReset();
  vi.mocked(openWebUrl).mockReset();
  for (const kind of ["success", "warning", "error"] as const) {
    vi.spyOn(toast, kind);
  }
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("the statuses", () => {
  it("are read when the menu opens, and only once", async () => {
    const { user } = await show();
    expect(api.statuses).not.toHaveBeenCalled();
    let answer!: (statuses: JiraStatus[]) => void;
    api.statuses.mockImplementationOnce(
      () => new Promise((done) => (answer = done)),
    );
    await user.click(status());
    expect(within(menu()!).getByRole("status")).toHaveTextContent(
      "Reading the statuses…",
    );
    expect(choices()).toEqual(["Open in Jira"]);

    await act(async () => answer(STATUSES));
    // As the groups of the list: what goes on first, and what is done last.
    expect(choices()).toEqual(["In Review", "Open", "Done", "Open in Jira"]);
    expect(
      [...menu()!.querySelectorAll("[data-sign]")].map(
        (mark) => (mark as SVGElement).dataset.sign,
      ),
    ).toEqual(["indeterminate", "new", "done"]);
    expect(inMenu("Open")).toHaveAttribute("aria-current", "true");
    expect(inMenu("Open")).toHaveFocus();

    await user.keyboard("{Escape}");
    expect(menu()).toBeNull();
    expect(status()).toHaveFocus();
    await user.keyboard("{Enter}");
    expect(choices()).toHaveLength(4);
    expect(api.statuses).toHaveBeenCalledTimes(1);
  });

  it("can be read again, and lead to Jira when they cannot", async () => {
    api.statuses.mockRejectedValueOnce(jiraError("JIRA_NETWORK"));
    const { user } = await show();
    await user.click(status());
    expect(within(menu()!).getByRole("alert")).toHaveTextContent(
      /could not be read\. Jira could not be reached/,
    );
    expect(choices()).toEqual(["Retry", "Open in Jira"]);
    await user.click(inMenu("Retry")!);
    expect(choices()).toHaveLength(4);
    expect(inMenu("Open")).toHaveFocus();

    await user.click(inMenu("Open in Jira")!);
    expect(openWebUrl).toHaveBeenCalledWith(`${SITE}/browse/ABC-1`);
    expect(menu()).toBeNull();
  });

  it("always have the present one, also when no other issue has any", async () => {
    api.statuses.mockResolvedValue([]);
    const { user } = await show();
    await user.click(status());
    expect(choices()).toEqual(["Open", "Open in Jira"]);
    await user.click(inMenu("Open")!);
    expect(menu()).toBeNull();
    expect(api.move).not.toHaveBeenCalled();
  });

  it("can be gone through with the arrows and with Tab", async () => {
    const { user } = await show();
    await user.click(status());
    await user.keyboard("{ArrowDown}");
    expect(inMenu("Done")).toHaveFocus();
    await user.keyboard("{ArrowDown}{ArrowDown}");
    expect(inMenu("In Review")).toHaveFocus();
    await user.keyboard("{ArrowUp}");
    expect(inMenu("Open in Jira")).toHaveFocus();
    await user.tab();
    expect(inMenu("In Review")).toHaveFocus();
  });
});

describe("a change", () => {
  it("only explicit confirmation writes", async () => {
    const { user } = await show();
    const { move } = api;
    await user.click(status());
    await user.keyboard("{ArrowUp}{Enter}");
    expect(menu()).toHaveTextContent(
      "Change to In Review?It changes in Jira, and your team sees it too.",
    );
    // Who does not see it hears with the button what it is about.
    for (const button of [change(), inMenu("Cancel")]) {
      expect(button).toHaveAccessibleDescription(
        "Change to In Review? It changes in Jira, and your team sees it too.",
      );
    }
    // The same key again takes it back.
    expect(inMenu("Cancel")).toHaveFocus();
    await user.keyboard("{Enter}");
    expect(choices()).toHaveLength(4);

    await user.click(inMenu("In Review")!);
    await user.keyboard("{Escape}");
    expect(choices()).toHaveLength(4);
    await user.click(inMenu("In Review")!);
    await user.click(inMenu("Cancel")!);
    await user.click(inMenu("Done")!);
    fireEvent.pointerDown(document.body);
    fireEvent.click(document.body);
    await settle();
    expect(menu()).toBeNull();
    expect(detail()).not.toBeNull();
    await user.click(status());
    // It begins at the statuses again.
    expect(choices()).toHaveLength(4);
    expect(move).not.toHaveBeenCalled();

    await user.click(inMenu("In Review")!);
    await user.click(change());
    expect(move).toHaveBeenCalledTimes(1);
    expect(move.mock.calls[0].slice(0, 3)).toEqual([
      jiraContext(),
      "ABC-1",
      "In Review",
    ]);
    expect(menu()).toBeNull();
    expect(status()).toHaveTextContent("In Review");
    expect(status()).toHaveFocus();
    expect(toast.success).toHaveBeenCalledWith("ABC-1 is now In Review");
  });

  it("is not confirmed by the key or the click that chose the status", async () => {
    const { user } = await show();
    await user.click(status());
    inMenu("In Review")!.focus();
    await user.keyboard("{Enter>}");
    expect(inMenu("Cancel")).toHaveFocus();
    // Held down, and even with the button to confirm in its way.
    change().focus();
    for (const type of ["keyDown", "keyDown"] as const) {
      const isFree = fireEvent[type](change(), {
        key: "Enter",
        code: "Enter",
        repeat: true,
      });
      expect(isFree).toBe(false);
    }
    await user.keyboard("{/Enter}{Escape}");

    fireEvent.click(inMenu("In Review")!, { detail: 1 });
    fireEvent.click(change(), { detail: 2 });
    expect(api.move).not.toHaveBeenCalled();
    fireEvent.click(change(), { detail: 1 });
    expect(api.move).toHaveBeenCalledTimes(1);
  });

  it("is sent once, and leaves all as it is until Jira has it", async () => {
    const { user } = await show();
    const { resolve } = answersLater();
    await user.click(status());
    await user.click(inMenu("In Review")!);
    const button = change();
    await user.dblClick(button);
    await user.keyboard("{Enter}{Enter}");
    expect(change()).toBe(button);
    expect(button).toHaveFocus();
    expect(button).toHaveAccessibleName("Changing…");
    expect(isOff(button) && isOff(inMenu("Cancel")!)).toBe(true);
    expect(status()).toHaveTextContent("Open");

    // Closed and opened again, it still says so.
    await user.keyboard("{Escape}");
    expect(menu()).toBeNull();
    expect(status()).toHaveAccessibleName("Status: Open. Changing…");
    await user.click(status());
    expect(menu()).toHaveTextContent("Change to In Review?");
    expect(isOff(change())).toBe(true);
    await user.click(change());
    expect(api.move).toHaveBeenCalledTimes(1);

    await resolve(REVIEW);
    expect(menu()).toBeNull();
    expect(status()).toHaveAccessibleName("Status: In Review");
  });

  it("waits for that of another issue", async () => {
    const { user } = await show();
    const { resolve } = answersLater();
    await user.click(status());
    await user.click(inMenu("In Review")!);
    await user.click(change());
    await user.keyboard("{Escape}");
    await act(() => jira().select("ABC-2"));
    await user.click(status());
    await user.click(inMenu("Done")!);
    expect(menu()).toHaveTextContent("ABC-1 is being changed first.");
    expect(isOff(change())).toBe(true);
    await user.click(change());
    expect(api.move).toHaveBeenCalledTimes(1);

    await resolve(REVIEW);
    expect(menu()).toHaveTextContent("Change to Done?");
    await user.click(change());
    expect(api.move).toHaveBeenCalledTimes(2);
    expect(api.move.mock.calls[1].slice(1, 3)).toEqual(["ABC-2", "Done"]);
  });

  it("names the issue where its list is hidden", async () => {
    const { user } = await show({ width: 800 });
    await user.click(status());
    await user.click(inMenu("In Review")!);
    expect(menu()).toHaveTextContent("ABC-1");
  });

  it("is refused in the words of Jira, and changes nothing here", async () => {
    const { user } = await show();
    const rowsBefore = jira().pages.assigned?.value.rows;
    api.move.mockRejectedValueOnce({
      ...jiraError("JIRA_REFUSED"),
      details: { sentence: "The field “Reviewer” is required." },
    });
    await user.click(status());
    await user.click(inMenu("In Review")!);
    await user.click(change());
    const rowsAfterRefusal = jira().pages.assigned?.value.rows;
    expect(rowsAfterRefusal).toEqual(rowsBefore);
    expect(status()).toHaveTextContent("Open");
    expect(within(menu()!).getByRole("alert")).toHaveTextContent(
      "Jira did not change the status.The field “Reviewer” is required.",
    );
    expect(choices()).toEqual(["Back to the statuses", "Open in Jira"]);
    expect(inMenu("Back to the statuses")).toHaveFocus();
    expect(toast.error).not.toHaveBeenCalled();
    await user.keyboard("{Enter}");
    expect(choices()).toHaveLength(4);
    expect(api.move).toHaveBeenCalledTimes(1);
  });

  it("leads to Jira for a status that Terminus cannot send", async () => {
    const { user } = await show();
    api.move.mockRejectedValueOnce(jiraError("JIRA_STATUS"));
    await user.click(status());
    await user.click(inMenu("In Review")!);
    await user.click(change());
    expect(menu()).toHaveTextContent(
      "The status was not changed.Terminus cannot send a status with this name. Change it in Jira.",
    );
    await user.click(inMenu("Open in Jira")!);
    expect(openWebUrl).toHaveBeenCalledWith(`${SITE}/browse/ABC-1`);
  });

  it("shows what Jira said also while nobody knows whether it has worked", async () => {
    const { user } = await show();
    api.move.mockRejectedValueOnce({
      ...jiraError("JIRA_UNCONFIRMED"),
      details: { sentence: "A field is required." },
    });
    await user.click(status());
    await user.click(inMenu("In Review")!);
    await user.click(change());
    const said = () => within(menu()!).getByRole("alert").textContent;
    const UNKNOWN = "It is not known whether Jira has changed it.";
    expect(said()).toBe(`${UNKNOWN}Jira said: A field is required.`);

    // It has another one, so that was why.
    await user.click(inMenu("Read again")!);
    expect(said()).toBe("Jira did not change the status.A field is required.");
    expect(choices()).toEqual(["Back to the statuses", "Open in Jira"]);
  });

  it("gives no older trouble with the issue as the reason", async () => {
    const { user } = await show();
    api.issue.mockRejectedValueOnce(jiraError("JIRA_NETWORK"));
    await act(() => jira().refresh(true));
    expect(jira().detailError?.code).toBe("JIRA_NETWORK");
    api.move.mockRejectedValueOnce(jiraError("JIRA_UNCONFIRMED"));
    await user.click(status());
    await user.click(inMenu("In Review")!);
    await user.click(change());
    const said = () => within(menu()!).getByRole("alert").textContent;
    expect(said()).toBe("It is not known whether Jira has changed it.");

    api.issue.mockRejectedValueOnce(jiraError("JIRA_TIMEOUT"));
    await user.click(inMenu("Read again")!);
    expect(said()).toMatch(/Jira did not answer in time\./);
  });

  it("waits for that of another account without naming it", async () => {
    const { user } = await show();
    const { resolve } = answersLater();
    await user.click(status());
    await user.click(inMenu("In Review")!);
    await user.click(change());
    api.check.mockResolvedValue(jiraContext(2));
    await act(() => jira().refresh(true));
    expect(menu()).toBeNull();

    await user.click(status());
    await user.click(inMenu("Done")!);
    expect(within(menu()!).getByRole("status")).toHaveTextContent(
      "Another change is still going on. Try again when it is done.",
    );
    expect(isOff(change())).toBe(true);
    await resolve(REVIEW);
    expect(isOff(change())).toBe(false);
    expect(toast.success).not.toHaveBeenCalled();
  });

  it("gives no older trouble with the list as the reason", async () => {
    const { user } = await show();
    api.list.mockRejectedValue(jiraError("JIRA_TIMEOUT"));
    await act(() => jira().refresh(true));
    expect(jira().error?.code).toBe("JIRA_TIMEOUT");
    api.move.mockRejectedValueOnce(jiraError("JIRA_UNCONFIRMED"));
    await user.click(status());
    await user.click(inMenu("In Review")!);
    await user.click(change());
    const said = () => within(menu()!).getByRole("alert").textContent;
    expect(said()).toBe("It is not known whether Jira has changed it.");

    api.check.mockRejectedValueOnce(jiraError("JIRA_NETWORK"));
    await user.click(inMenu("Read again")!);
    expect(said()).toMatch(/Jira could not be reached\./);
  });

  it("can be read again when nobody knows whether it has worked", async () => {
    const { user } = await show();
    const send = async () => {
      api.move.mockRejectedValueOnce(jiraError("JIRA_UNCONFIRMED"));
      await user.click(inMenu("In Review")!);
      await user.click(change());
    };
    await user.click(status());
    await send();
    expect(menu()).toHaveTextContent(
      "It is not known whether Jira has changed it.",
    );
    expect(choices()).toEqual(["Read again", "Open in Jira"]);
    // It is still there, whatever the user does meanwhile.
    await user.keyboard("{Escape}");
    expect(menu()).toBeNull();
    await user.click(status());
    expect(choices()).toEqual(["Read again", "Open in Jira"]);

    api.issue.mockRejectedValueOnce(jiraError("JIRA_NETWORK"));
    await user.click(inMenu("Read again")!);
    expect(menu()).toHaveTextContent("Jira could not be reached.");

    await user.click(inMenu("Read again")!);
    expect(menu()).toHaveTextContent("The status in Jira is now: Open.");
    expect(choices()).toEqual(["Back to the statuses", "Open in Jira"]);
    expect(inMenu("Back to the statuses")).toHaveFocus();
    await user.click(inMenu("Back to the statuses")!);

    await send();
    has(REVIEW);
    await user.click(inMenu("Read again")!);
    expect(menu()).toBeNull();
    expect(status()).toHaveTextContent("In Review");
    expect(toast.success).toHaveBeenCalledTimes(1);
    expect(api.move).toHaveBeenCalledTimes(2);
  });

  it("closed_view_never_refreshes", async () => {
    const { user, unmount } = await show();
    const { reject } = answersLater();
    await user.click(status());
    await user.click(inMenu("In Review")!);
    await user.click(change());
    const asked = () =>
      [api.check, api.list, api.issue, api.statuses, api.move].reduce(
        (sum, { mock }) => sum + mock.calls.length,
        0,
      );
    const before = asked();
    unmount();
    await reject(jiraError("JIRA_UNCONFIRMED"));
    act(() => void window.dispatchEvent(new Event("focus")));
    await settle();
    const readsAfterClose = asked() - before;
    expect(readsAfterClose).toBe(0);
    expect(toast.success).not.toHaveBeenCalled();
    expect(toast.warning).not.toHaveBeenCalled();

    let answer!: (issue: JiraIssue) => void;
    api.issue.mockImplementationOnce(
      () => new Promise((done) => (answer = done)),
    );
    const again = await show();
    // Nothing is claimed, and nothing sent, before Jira has said it.
    await again.user.click(status());
    expect(within(menu()!).getByRole("status")).toHaveTextContent(
      "Reading the issue…",
    );
    expect(within(menu()!).queryByRole("alert")).toBeNull();
    expect(choices()).toEqual(["Open in Jira"]);
    await act(async () => answer(jiraIssue("ABC-1", { status: REVIEW })));
    expect(menu()).toBeNull();
    expect(status()).toHaveTextContent("In Review");
    expect(toast.success).toHaveBeenCalledWith("ABC-1 is now In Review");
    expect(api.move).toHaveBeenCalledTimes(1);
  });

  it("says that nobody knows it when the first look fails", async () => {
    const { user, unmount } = await show();
    const { reject } = answersLater();
    await user.click(status());
    await user.click(inMenu("In Review")!);
    await user.click(change());
    unmount();
    await reject(jiraError("JIRA_UNCONFIRMED"));

    let fail!: (error: unknown) => void;
    api.issue.mockImplementationOnce(
      () => new Promise((_done, failed) => (fail = failed)),
    );
    const again = await show();
    await again.user.click(status());
    await act(async () => fail(jiraError("JIRA_NETWORK")));
    expect(within(menu()!).getByRole("alert")).toHaveTextContent(
      /^It is not known whether Jira has changed it\.Jira could not be reached\./,
    );
    expect(inMenu("Read again")).toHaveFocus();
    await again.user.keyboard("{Enter}");
    expect(menu()).toHaveTextContent("The status in Jira is now: Open.");
    expect(inMenu("Back to the statuses")).toHaveFocus();
  });
});

describe("around the menu", () => {
  it("Escape goes back one step at a time", async () => {
    const { user } = await show();
    await user.click(status());
    await user.click(inMenu("In Review")!);
    const steps = [
      () => choices().length === 4,
      () => menu() === null && detail() !== null,
      () => detail() === null && !onClose.mock.calls.length,
      () => onClose.mock.calls.length === 1,
    ];
    for (const isThere of steps) {
      await user.keyboard("{Escape>}");
      expect(isThere()).toBe(true);
      // Held down, it does no more than that.
      act(() => {
        fireEvent.keyDown(document.activeElement ?? document.body, {
          key: "Escape",
          code: "Escape",
          repeat: true,
        });
      });
      expect(isThere()).toBe(true);
      await user.keyboard("{/Escape}");
      await settle();
    }
  });

  it("keeps the keys of the view and of the window away", async () => {
    const { user } = await show();
    await user.click(status());
    expect(useOverlays.getState().open).toBe(1);
    await user.keyboard("/{ArrowDown}");
    expect(menu()).toContainElement(document.activeElement as HTMLElement);
    expect(jira().selected).toBe("ABC-1");
    expect(screen.getByTestId("jira-hints")).toHaveTextContent(
      "↑↓ move ↵ choose Esc back",
    );
    await user.keyboard("{Escape}");
    expect(useOverlays.getState().open).toBe(0);
    expect(screen.getByTestId("jira-hints")).toHaveTextContent(
      /Esc close the issue/,
    );
  });

  it("does not open without a connection, and says why", async () => {
    const { user } = await show();
    api.check.mockRejectedValueOnce(jiraError("JIRA_AUTH"));
    await act(() => jira().refresh(true));
    expect(isOff(status())).toBe(true);
    expect(status()).toHaveAccessibleDescription(
      "To change the status, connect to Jira again first.",
    );
    await user.click(status());
    status().focus();
    await user.keyboard("{Enter}");
    expect(menu()).toBeNull();
    expect(api.statuses).not.toHaveBeenCalled();
  });

  it("opens the same menu for an issue of the team", async () => {
    api.list.mockResolvedValue({
      ...jiraPage("ABC-1"),
      rows: jiraPage("ABC-1").rows.map((row) => ({
        ...row,
        mine: false,
        assignee: "Bob Example",
      })),
    });
    const { user } = await show();
    await user.click(status());
    await user.click(inMenu("In Review")!);
    await user.click(change());
    expect(api.move).toHaveBeenCalledTimes(1);
  });

  it("goes to nobody else when the issue changes behind the question", async () => {
    const { user } = await show();
    await user.click(status());
    await user.click(inMenu("In Review")!);
    // The user can press the button of a terminal's issue, for example.
    await act(() => jira().select("ABC-2"));
    expect(menu()).toBeNull();
    await act(() => jira().select("ABC-1"));
    expect(menu()).toBeNull();
    // Somebody else has done it by now.
    await user.click(status());
    await user.click(inMenu("In Review")!);
    has(REVIEW);
    await act(() => jira().refresh(true));
    expect(inMenu(/^Change/)).toBeNull();
    expect(inMenu("In Review")).toHaveAttribute("aria-current", "true");
    expect(api.move).not.toHaveBeenCalled();
  });

  it("is not there before the issue is read", async () => {
    api.issue.mockImplementation(() => new Promise(() => undefined));
    await show();
    expect(detail()).toHaveTextContent("Open");
    expect(screen.queryByRole("button", { name: /^Status: / })).toBeNull();
    expect(jira().moves).toEqual({});
    expect(OPEN.name).toBe("Open");
  });
});
