import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useOverlays } from "@/components/ui/overlay-mark";
import { TooltipProvider } from "@/components/ui/tooltip";
import { useUiStore } from "@/features/ui/uiStore";
import i18n from "@/i18n";
import { fakeJiraApi, SITE } from "@/test/jiraApi";
import { stubWorkspaceWidth } from "@/test/workspaceWidth";
import { JiraArea } from "./JiraArea";
import { resetJiraStoreForTests, setJiraApi, useJiraStore } from "./jiraStore";

/** What an issue must not be able to do to the terminals. */
let breaks = false;
vi.mock("./IssueDetail", async (load) => {
  const { IssuePane, ...rest } = await load<typeof import("./IssueDetail")>();
  return {
    ...rest,
    IssuePane: (props: Parameters<typeof IssuePane>[0]) => {
      if (breaks) throw new Error("ABC-1 cannot be drawn");
      return <IssuePane {...props} />;
    },
  };
});

let api: ReturnType<typeof fakeJiraApi>;
const ui = () => useUiStore.getState();
const target = { site: SITE, key: "ABC-1" };
const sentence =
  "The Jira view ran into an error; your terminals keep running.";

beforeEach(() => {
  breaks = false;
  resetJiraStoreForTests();
  api = fakeJiraApi();
  setJiraApi(api);
  stubWorkspaceWidth(1200);
  useUiStore.setState({ jira: null, previewed: null });
  // React says so when something cannot be drawn.
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(() => {
  act(() => ui().closeJira());
  useOverlays.setState({ open: 0, isNavigating: false, from: null });
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function show() {
  return render(
    <TooltipProvider>
      <textarea aria-label="terminal" />
      <JiraArea />
    </TooltipProvider>,
  );
}

it("asks nothing and draws nothing until it is opened", async () => {
  show();
  await act(async () => undefined);
  expect(document.querySelector("[data-jira]")).toBeNull();
  expect(api.check).not.toHaveBeenCalled();
  act(() => ui().openJira());
  expect(await screen.findByText("Title of ABC-1")).toBeVisible();
});

describe("when the view cannot be drawn", () => {
  async function fail() {
    show();
    act(() => screen.getByLabelText("terminal").focus());
    breaks = true;
    act(() => ui().openJira(target));
    return screen.findByRole("alert");
  }

  it("says so in its place, and what is around it stays", async () => {
    const notice = await fail();
    expect(notice).toHaveTextContent(sentence);
    expect(notice).not.toHaveTextContent("ABC-1");
    expect(screen.getByLabelText("terminal")).toBeVisible();
    expect(document.querySelector("[data-jira]")).toContainElement(
      document.activeElement as HTMLElement,
    );
    // The tool is asked nothing for a view that is not there.
    const asked = api.check.mock.calls.length;
    act(() => void window.dispatchEvent(new Event("focus")));
    expect(api.check).toHaveBeenCalledTimes(asked);
  });

  it("speaks Turkish, too", async () => {
    await act(() => i18n.changeLanguage("tr"));
    expect(await fail()).toHaveTextContent(
      "Jira görünümünde bir hata oluştu, terminalleriniz çalışmaya devam ediyor.",
    );
    expect(screen.getByRole("button", { name: "Yeniden dene" })).toBeVisible();
    expect(screen.getByRole("button", { name: "Kapat" })).toBeVisible();
    await act(() => i18n.changeLanguage("en"));
  });

  it("tries again without the issue that was open", async () => {
    await fail();
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("Title of ABC-1")).toBeVisible();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(useJiraStore.getState().selected).toBeNull();
    expect(ui().jira).not.toBeNull();
  });

  it("leaves the keyboard to a field beside it", async () => {
    show();
    act(() => ui().openJira());
    await screen.findByText("Title of ABC-1");
    // It breaks by itself while the user types somewhere else.
    const field = screen.getByLabelText("terminal");
    act(() => field.focus());
    breaks = true;
    await act(() => useJiraStore.getState().select("ABC-1"));
    expect(screen.getByRole("alert")).toHaveTextContent(sentence);
    expect(field).toHaveFocus();
  });

  it("takes the keyboard when the view had it", async () => {
    show();
    act(() => ui().openJira());
    fireEvent.click(await screen.findByText("Title of ABC-2"));
    act(() => screen.getByRole("textbox", { name: "Search issues" }).focus());
    breaks = true;
    await act(() => useJiraStore.getState().select("ABC-1"));
    expect(screen.getByRole("alert")).toHaveFocus();
  });

  it("closes with its button", async () => {
    await fail();
    await userEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(ui().jira).toBeNull();
    // The next time it is drawn anew.
    breaks = false;
    act(() => ui().openJira(target));
    await waitFor(() =>
      expect(screen.getByRole("complementary")).toBeVisible(),
    );
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("closes with Escape, but not with one for something else", async () => {
    await fail();
    const press = (init: KeyboardEventInit = {}) =>
      fireEvent.keyDown(document.activeElement!, { key: "Escape", ...init });
    press({ repeat: true });
    press({ isComposing: true });
    press({ shiftKey: true });
    act(() => useOverlays.setState({ open: 1 }));
    press();
    act(() => useOverlays.setState({ open: 0 }));
    act(() => ui().setPreviewed("t1"));
    press();
    act(() => ui().setPreviewed(null));
    expect(ui().jira).not.toBeNull();
    press();
    expect(ui().jira).toBeNull();
  });
});
