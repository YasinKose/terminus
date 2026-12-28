import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

/** Whether the part of the application with the view can be loaded. */
let isMissing = false;
const load = vi.fn();

/** What was loaded once stays, so each test gets its own application. */
async function start() {
  const [{ JiraArea }, { setJiraApi }, { useUiStore }, { fakeJiraApi, SITE }] =
    await Promise.all([
      import("./JiraArea"),
      import("./jiraStore"),
      import("@/features/ui/uiStore"),
      import("@/test/jiraApi"),
    ]);
  const { TooltipProvider } = await import("@/components/ui/tooltip");
  setJiraApi(fakeJiraApi());
  render(
    <TooltipProvider>
      <JiraArea />
    </TooltipProvider>,
  );
  const open = () =>
    act(() => useUiStore.getState().openJira({ site: SITE, key: "ABC-1" }));
  return { open, close: () => act(() => useUiStore.getState().closeJira()) };
}

const issue = () => screen.findByRole("complementary", { name: /ABC-1/ });

beforeEach(async () => {
  vi.resetModules();
  // Each time, as a mock that was loaded once stays as well.
  vi.doMock("./JiraView", async (original) => {
    load();
    if (isMissing) throw new TypeError("Importing a module script failed.");
    return original();
  });
  await import("@/i18n");
  load.mockClear();
  isMissing = true;
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(() => {
  vi.doUnmock("./JiraView");
  vi.restoreAllMocks();
});

it("tries again with the issue that was asked for", async () => {
  const { open } = await start();
  open();
  await screen.findByRole("alert");
  isMissing = false;
  await userEvent.click(screen.getByRole("button", { name: "Try again" }));
  expect(await issue()).toBeVisible();
});

it("is loaded anew the next time that it is opened", async () => {
  const { open, close } = await start();
  open();
  await screen.findByRole("alert");
  close();
  isMissing = false;
  open();
  expect(await issue()).toBeVisible();
});

it("is loaded once when nothing is wrong", async () => {
  isMissing = false;
  const { open, close } = await start();
  for (const _again of [1, 2]) {
    open();
    expect(await issue()).toBeVisible();
    close();
  }
  expect(load).toHaveBeenCalledOnce();
});
