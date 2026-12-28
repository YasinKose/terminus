import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { toast } from "sonner";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/components/ui/tooltip";
import { useProjectStore } from "@/features/projects/projectStore";
import { useSettingsStore } from "@/features/settings/settingsStore";
import i18n from "@/i18n";
import { copyText } from "@/lib/tauri/clipboard";
import type { ProjectRecord } from "@/lib/tauri/contracts";
import type { JiraIssue } from "@/lib/tauri/jira";
import * as detection from "@/platform/detection";
import { jiraContext, jiraIssue, SITE } from "@/test/jiraApi";
import { ClaudeBox } from "./ClaudeBox";
import { resetJiraStoreForTests, useJiraStore } from "./jiraStore";
import { MAX_BYTES, NEW_DRAFT, prepare } from "./prompt";

vi.mock("@/lib/tauri/clipboard", () => ({ copyText: vi.fn(async () => true) }));

const project = (id: string, displayName = id): ProjectRecord => ({
  id,
  canonicalPath: `/work/${id}`,
  displayName,
  color: "#2DD4BF",
  lastActiveWorkspaceId: null,
  createdAt: 1,
  updatedAt: 1,
});

const onStart = vi.fn(async (_projectId: string, _text: string) => undefined);
const onReady = vi.fn();
const saveSetting = vi.fn(async (_key: string, _value: unknown) => undefined);
const jira = () => useJiraStore.getState();
const draft = (key = "ABC-1") => jira().drafts[key];

function on(platform: detection.DesktopPlatform) {
  vi.spyOn(detection, "detectDesktopPlatform").mockReturnValue(platform);
}

function show(
  issue: JiraIssue = jiraIssue("ABC-1"),
  start: typeof onStart | undefined = onStart,
) {
  const user = userEvent.setup();
  const view = (shown: JiraIssue) => (
    <TooltipProvider>
      <section data-jira tabIndex={-1}>
        <ClaudeBox
          key={shown.key}
          issue={shown}
          onStart={start}
          onReady={onReady}
        />
      </section>
    </TooltipProvider>
  );
  const { rerender, unmount } = render(view(issue));
  return { user, unmount, change: (to: JiraIssue) => rerender(view(to)) };
}

const button = (name: string | RegExp) => screen.getByRole("button", { name });
const start = () => button(/^Start/);
const note = () => screen.getByRole("textbox", { name: "Note to Claude" });
const text = () =>
  screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Text for Claude" });
const folder = () => screen.getByRole("combobox", { name: "Folder" });
const mode = (name: string) => screen.getByRole("radio", { name });
const remember = (projectId: string, code = "ABC") =>
  useSettingsStore.setState({ jiraFolders: { [`${SITE}/${code}`]: projectId } });

async function choose(user: ReturnType<typeof userEvent.setup>, name: string) {
  act(() => folder().focus());
  await user.keyboard("{Enter}");
  const option = await screen.findByRole("option", { name });
  act(() => option.focus());
  await user.keyboard("{Enter}");
}

beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn();
  resetJiraStoreForTests();
  useJiraStore.setState({ context: jiraContext() });
  onStart.mockReset().mockResolvedValue(undefined);
  onReady.mockReset();
  saveSetting.mockReset().mockResolvedValue(undefined);
  vi.mocked(copyText).mockReset().mockResolvedValue(true);
  useProjectStore.setState({ projects: [project("shop"), project("api")] });
  useSettingsStore.setState({ jiraFolders: {} });
  useSettingsStore.getState().setApi({
    saveProfile: async (profile) => profile,
    deleteProfile: async () => undefined,
    saveSetting,
  });
  on("macos");
});

afterEach(() => {
  Reflect.deleteProperty(Element.prototype, "scrollIntoView");
  vi.restoreAllMocks();
  useProjectStore.setState({ projects: [] });
});

describe("what goes to Claude", () => {
  it("is what the preview shows, letter by letter", async () => {
    remember("shop");
    const issue = jiraIssue("ABC-1", {
      description: "See @README.md\r\nand \u200bmore\n\n",
    });
    const { user } = show(issue);
    await user.click(mode("Plan first"));
    await user.type(note(), "Mind @src/a.ts");
    await user.click(button("Text to be sent"));
    const shown = text().value;
    expect(shown).toContain("> See @ README.md\n> and more");
    expect(shown).toContain("Mind @src/a.ts");
    expect(shown).toBe(prepare(issue, draft()!, "en").text);
    await user.click(start());
    expect(onStart).toHaveBeenCalledExactlyOnceWith("shop", shown);
  });

  it("is written in the language of Terminus", async () => {
    await act(() => i18n.changeLanguage("tr"));
    const { user } = show();
    expect(mode("Uygula")).toBeChecked();
    await user.click(button("Gidecek metin"));
    const field = screen.getByRole("textbox", { name: "Claude'a gidecek metin" });
    expect((field as HTMLTextAreaElement).value).toMatch(/^Bu işi yap\./);
  });

  it("says that others wrote it, also before it is looked at", async () => {
    const { user } = show();
    const warning = /^Others wrote this text in Jira, and Claude may take it for/;
    expect(screen.getByText(warning)).toBeVisible();
    expect(note()).toHaveAccessibleDescription(warning);
    await user.click(button("Text to be sent"));
    expect(screen.getByText(warning)).toBeVisible();
    expect(text()).toHaveAccessibleDescription(warning);
    expect(text()).toHaveFocus();
    fireEvent.change(text(), { target: { value: "Only this" } });
    await user.click(button("Back to the short form"));
    expect(screen.getByText(warning)).toBeVisible();
  });

  it("says when it has changed while the user reads it", async () => {
    const { user, change } = show();
    const changed = "The issue was read again, and this text has changed.";
    const said = () => screen.getByRole("status").textContent;
    const other = jiraIssue("ABC-1", { description: "Another one" });
    // Nobody has read it before.
    change(jiraIssue("ABC-1", { description: "First" }));
    await user.click(button("Text to be sent"));
    expect(said()).toBe("");
    // The same words for Claude.
    change(jiraIssue("ABC-1", { description: "First", updated: "2026-12-02" }));
    await user.click(mode("Plan first"));
    expect(said()).toBe("");

    change(other);
    expect(said()).toBe(changed);
    expect(text().value).toContain("> Another one");
    await user.click(button("Back to the short form"));
    expect(said()).toBe("");
    await user.click(button("Text to be sent"));
    expect(said()).toBe("");

    // One that the user has written stays as it is.
    fireEvent.change(text(), { target: { value: "Only this" } });
    change(jiraIssue("ABC-1", { description: "Yet another" }));
    expect(text()).toHaveValue("Only this");
    expect(said()).toBe("");
    await user.click(button("Back to the prepared text"));
    expect(text().value).toContain("> Yet another");
    expect(said()).toBe("");
  });

  it("says how many comments had no room", async () => {
    const comments = [1, 2, 3].map(() => ({
      author: "Ada Example",
      created: "2026-12-01T10:00:00.000+0000",
      body: "ş".repeat(14_000),
    }));
    remember("shop");
    const { change } = show(jiraIssue("ABC-1"));
    // There before its text: only then is the text read to who hears the page.
    const state = screen.getByRole("status");
    expect(state).toBeEmptyDOMElement();
    change(jiraIssue("ABC-1", { comments }));
    expect(state).toHaveTextContent(
      "1 comment, the oldest, was left out: the text can have at most 64 KB.",
    );
    expect(start()).toBeEnabled();
    change(jiraIssue("ABC-1"));
    expect(state).toBeInTheDocument();
    expect(state).toBeEmptyDOMElement();
  });

  it("cannot be too long, and is never cut", async () => {
    remember("shop");
    const { user } = show(
      jiraIssue("ABC-1", { description: "ş".repeat(MAX_BYTES / 2) }),
    );
    expect(screen.getByRole("status")).toHaveTextContent(
      /^The text has 64\.\d KB and can have at most 64 KB\. Shorten it\.$/,
    );
    expect(start()).toBeDisabled();
    fireEvent.keyDown(note(), { key: "Enter", metaKey: true });
    expect(onStart).not.toHaveBeenCalled();
    await user.click(button("Text to be sent"));
    fireEvent.change(text(), { target: { value: "Shorter" } });
    expect(start()).toBeEnabled();
    fireEvent.change(text(), { target: { value: " \n" } });
    expect(screen.getByRole("status")).toHaveTextContent("The text is empty.");
    expect(start()).toBeDisabled();
  });
});

describe("a text that was edited by hand", () => {
  const edit = (value: string) => fireEvent.change(text(), { target: { value } });

  it("edited text survives refresh", async () => {
    remember("shop");
    const { user, change, unmount } = show();
    await user.type(note(), "My note");
    await user.click(button("Text to be sent"));
    edit("Only this\n");
    change(jiraIssue("ABC-1", { description: "Another one" }));
    expect(text()).toHaveValue("Only this\n");

    // Nothing else counts, and that can be seen.
    expect(mode("Implement")).toBeDisabled();
    expect(screen.getByText(/only that is sent now/)).toBeVisible();
    await user.click(button("Back to the short form"));
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(screen.getByText(/only that is sent now/)).toBeVisible();

    // Also when the issue was closed meanwhile.
    unmount();
    show(jiraIssue("ABC-1", { description: "Another one" }));
    expect(text()).toHaveValue("Only this\n");
    await user.click(start());
    // The shell would drop the last line feed anyway.
    expect(onStart).toHaveBeenCalledWith("shop", "Only this");

    await user.click(button("Back to the prepared text"));
    expect(text()).toHaveFocus();
    expect(text().value).toMatch(/My note\n\nWhat follows comes from Jira/);
    expect(text().value).toContain("ABC-1: Title of ABC-1\n\n> Another one");
    expect(draft()).toMatchObject({ edited: null, note: "My note" });
    expect(mode("Implement")).toBeEnabled();
  });

  it("follows the issue as long as nobody has edited it", async () => {
    const { user, change } = show();
    await user.click(button("Text to be sent"));
    change(jiraIssue("ABC-1", { description: "Another one" }));
    expect(text().value).toContain("Another one");
  });

  it("shows at once what is put before a command", async () => {
    remember("shop");
    const { user } = show();
    await user.click(button("Text to be sent"));
    edit("go on");
    text().setSelectionRange(0, 0);
    await user.keyboard("/");
    expect(text()).toHaveValue("ABC-1\n/go on");
    // What is typed next goes where the user is.
    expect(text().selectionStart).toBe("ABC-1\n/".length);
    await user.keyboard("p");
    expect(text()).toHaveValue("ABC-1\n/pgo on");
    await user.click(start());
    expect(onStart).toHaveBeenCalledWith("shop", "ABC-1\n/pgo on");
  });

  it("belongs to one issue", async () => {
    const { user, change } = show();
    await user.click(button("Text to be sent"));
    edit("Only this");
    change(jiraIssue("ABC-2"));
    expect(note()).toHaveValue("");
    change(jiraIssue("ABC-1"));
    expect(text()).toHaveValue("Only this");
  });
});

describe("the folder", () => {
  it("has to be chosen once for each project of Jira", async () => {
    const { user, change } = show();
    expect(folder()).toHaveTextContent("Choose a folder");
    expect(start()).toBeDisabled();
    // Tells what is missing.
    fireEvent.keyDown(note(), { key: "Enter", metaKey: true });
    expect(folder()).toHaveFocus();
    expect(onStart).not.toHaveBeenCalled();

    await choose(user, "api");
    expect(folder()).toHaveTextContent("api");
    expect(saveSetting).toHaveBeenCalledExactlyOnceWith("jira.folders", {
      [`${SITE}/ABC`]: "api",
    });
    await user.click(start());
    expect(onStart).toHaveBeenCalledWith("api", expect.any(String));

    change(jiraIssue("ABC-2"));
    expect(folder()).toHaveTextContent("api");
    change(jiraIssue("XYZ-1"));
    expect(folder()).toHaveTextContent("Choose a folder");
  });

  it("stays the chosen one for an issue when another one is remembered", async () => {
    const { user } = show();
    await choose(user, "api");
    act(() => remember("shop"));
    expect(folder()).toHaveTextContent("api");
  });

  it("is asked for again when its project is gone", async () => {
    remember("gone");
    jira().setDraft("ABC-1", { ...NEW_DRAFT, projectId: "gone" });
    show();
    expect(folder()).toHaveTextContent("Choose a folder");
    act(() => remember("shop"));
    expect(folder()).toHaveTextContent("shop");
    expect(start()).toBeEnabled();
  });

  it("is still used when it could not be saved", async () => {
    const error = vi.spyOn(toast, "error");
    saveSetting.mockRejectedValue(new Error("disk full"));
    const { user } = show();
    await choose(user, "shop");
    expect(error).toHaveBeenCalledWith("Could not save the setting", {
      description: "disk full",
    });
    expect(start()).toBeEnabled();
  });

  it("tells two of the same name apart", async () => {
    useProjectStore.setState({
      projects: [project("a", "web"), project("b", "web"), project("shop")],
    });
    const { user } = show();
    act(() => folder().focus());
    await user.keyboard("{Enter}");
    expect(
      (await screen.findAllByRole("option")).map((one) => one.textContent),
    ).toEqual(["web/work/a", "web/work/b", "shop"]);
  });

  it("cannot be chosen when there is none", () => {
    useProjectStore.setState({ projects: [] });
    show();
    expect(folder()).toBeDisabled();
    expect(folder()).toHaveTextContent("No open project");
  });
});

describe("starting", () => {
  it.each([
    ["macos", { metaKey: true }, { ctrlKey: true }, "⌘↵"],
    ["linux", { ctrlKey: true }, { metaKey: true }, "Ctrl+↵"],
  ] as const)("works with a key on %s", async (platform, own, other, name) => {
    on(platform);
    remember("shop");
    show();
    const press = (more: object) =>
      fireEvent.keyDown(note(), { key: "Enter", ...more });
    expect(start()).toHaveTextContent(name);
    expect(press({})).toBe(true);
    for (const more of [other, { ...own, shiftKey: true }, { ...own, altKey: true }]) {
      press(more);
    }
    expect(onStart).not.toHaveBeenCalled();
    expect(press(own)).toBe(false);
    expect(press({ ...own, repeat: true })).toBe(false);
    await act(async () => undefined);
    expect(onStart).toHaveBeenCalledOnce();
  });

  it("does not happen twice at the same time", async () => {
    remember("shop");
    let done = () => undefined as void;
    onStart.mockReturnValue(
      new Promise((resolve) => (done = () => resolve(undefined))),
    );
    const { user } = show();
    const press = () =>
      fireEvent.keyDown(note(), { key: "Enter", metaKey: true });
    act(() => {
      press();
      press();
    });
    expect(start()).toBeDisabled();
    press();
    expect(onStart).toHaveBeenCalledOnce();
    await act(async () => done());
    expect(start()).toBeEnabled();
    await user.click(start());
    expect(onStart).toHaveBeenCalledTimes(2);
  });

  it("keeps the draft and says so when it has failed", async () => {
    const error = vi.spyOn(toast, "error");
    remember("shop");
    onStart.mockRejectedValue(new Error("no shell"));
    const { user } = show();
    await user.type(note(), "My note");
    await user.click(start());
    expect(error).toHaveBeenCalledWith("Claude could not be started for ABC-1", {
      description: "no shell",
    });
    expect(note()).toHaveValue("My note");
    expect(start()).toBeEnabled();
  });

  it("is not possible before Terminus can do it", () => {
    remember("shop");
    render(
      <section data-jira>
        <ClaudeBox issue={jiraIssue("ABC-1")} onReady={onReady} />
      </section>,
    );
    expect(start()).toBeDisabled();
    // So the hint for its key is not there either.
    expect(onReady).not.toHaveBeenCalledWith(true);
  });
});

describe("on Windows", () => {
  it("Windows copies without spawning", async () => {
    on("windows");
    const issue = jiraIssue("ABC-1");
    const prepared = prepare(issue, NEW_DRAFT, "en");
    const { user } = show(issue);
    expect(screen.queryByRole("combobox")).toBeNull();
    expect(screen.queryByRole("button", { name: /^Start/ })).toBeNull();
    const success = vi.spyOn(toast, "success");
    await user.click(button(/^Copy text/));
    expect(copyText).toHaveBeenCalledWith(prepared.text);
    expect(success).toHaveBeenCalledWith("Text copied");
    fireEvent.keyDown(note(), { key: "Enter", ctrlKey: true });
    expect(copyText).toHaveBeenCalledTimes(2);
    expect(onStart).not.toHaveBeenCalled();
    await act(async () => undefined);
  });

  it("copies nothing that is too long", () => {
    on("windows");
    show(jiraIssue("ABC-1", { description: "x".repeat(MAX_BYTES) }));
    expect(button(/^Copy text/)).toBeDisabled();
  });
});

describe("the keyboard", () => {
  it("chooses what is asked for with the arrows", async () => {
    const { user } = show();
    act(() => mode("Implement").focus());
    await user.keyboard("{ArrowRight}");
    expect(mode("Plan first")).toBeChecked();
    expect(mode("Plan first")).toHaveFocus();
    await user.keyboard("{ArrowLeft}{ArrowLeft}");
    expect(mode("Investigate")).toBeChecked();
    // One of them is reached with Tab, not each.
    expect(mode("Investigate")).toHaveAttribute("tabindex", "0");
    expect(mode("Implement")).toHaveAttribute("tabindex", "-1");
  });

  it("closes the preview with Escape, once, and keeps what was edited", async () => {
    const { user } = show();
    const onEscape = vi.fn((event: KeyboardEvent) => event.defaultPrevented);
    window.addEventListener("keydown", onEscape);
    await user.click(button("Text to be sent"));
    await user.keyboard("{Escape}");
    expect(onEscape).toHaveLastReturnedWith(true);
    expect(note()).toHaveFocus();
    // The next one is for the issue.
    await user.keyboard("{Escape}");
    expect(onEscape).toHaveLastReturnedWith(false);

    await user.click(button("Text to be sent"));
    fireEvent.change(text(), { target: { value: "Only this" } });
    await user.keyboard("{Escape}");
    expect(draft()?.edited).toBe("Only this");
    expect(button("Text to be sent")).toHaveFocus();
    window.removeEventListener("keydown", onEscape);
  });

  it("says whether the key for it does something", () => {
    const { change, unmount } = show();
    // The first press goes to the folder.
    expect(onReady).toHaveBeenLastCalledWith(true);
    change(jiraIssue("ABC-1", { description: "x".repeat(MAX_BYTES) }));
    expect(onReady).toHaveBeenLastCalledWith(false);
    change(jiraIssue("ABC-1"));
    expect(onReady).toHaveBeenLastCalledWith(true);
    act(() => useProjectStore.setState({ projects: [] }));
    expect(onReady).toHaveBeenLastCalledWith(false);
    act(() => on("windows"));
    change(jiraIssue("ABC-1", { title: "Another" }));
    expect(onReady).toHaveBeenLastCalledWith(true);
    unmount();
    expect(onReady).toHaveBeenLastCalledWith(false);
  });

  it("leaves Escape to an input method", async () => {
    const { user } = show();
    await user.click(button("Text to be sent"));
    fireEvent.keyDown(text(), { key: "Escape", keyCode: 229 });
    expect(text()).toBeVisible();
  });

  it("goes to the note, once, for an issue that is to be given", async () => {
    useJiraStore.setState({ giving: "ABC-1" });
    const { change } = show();
    await waitFor(() => expect(note()).toHaveFocus());
    expect(jira().giving).toBeNull();
    act(() => note().blur());
    change(jiraIssue("ABC-1", { description: "Another one" }));
    expect(note()).not.toHaveFocus();
  });
});
