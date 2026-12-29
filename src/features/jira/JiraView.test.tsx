import { act, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { toast } from "sonner";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useOverlays } from "@/components/ui/overlay-mark";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  resetClaudeResumeForTests,
  setClaudeApi,
} from "@/features/claude/resume";
import {
  resetAttentionForTests,
  useAttentionStore,
} from "@/features/notifications/attention";
import { goToTerminal } from "@/features/notifications/goToTerminal";
import type { AttentionReason } from "@/features/notifications/programStatus";
import { createTerminalLeaf } from "@/features/panes/model";
import { useProjectStore } from "@/features/projects/projectStore";
import {
  resetSessionMemoryForTests,
  setSessionMemoryApi,
  useSessionMemory,
} from "@/features/sessions/sessionMemory";
import {
  resetTerminalStoreForTests,
  useTerminalStore,
} from "@/features/terminal/terminalStore";
import { useUiStore } from "@/features/ui/uiStore";
import { useWorkspaceStore } from "@/features/workspaces/workspaceStore";
import i18n from "@/i18n";
import { copyText } from "@/lib/tauri/clipboard";
import type { JiraIssue, JiraPage, JiraTarget } from "@/lib/tauri/jira";
import { openWebUrl } from "@/lib/tauri/links";
import { fakeClaudeApi } from "@/test/claudeApi";
import {
  fakeJiraApi,
  jiraContext,
  jiraError,
  jiraIssue,
  jiraPage,
  jiraRow,
  OTHER_SITE,
  SITE,
  STATUSES,
  teamPage,
} from "@/test/jiraApi";
import * as detection from "@/platform/detection";
import { stubWorkspaceWidth } from "@/test/workspaceWidth";
import { noteFailure } from "./failures";
import { groupIssues } from "./groupIssues";
import { IssueDetail } from "./IssueDetail";
import { IssueMark } from "./IssueMarks";
import { JiraView } from "./JiraView";
import { launchIssue } from "./launch";
import { HINT_AFTER_MS } from "./LinkedTerminal";
import {
  issueId,
  resetJiraStoreForTests,
  setJiraApi,
  useJiraStore,
} from "./jiraStore";

vi.mock("@/lib/tauri/clipboard", () => ({ copyText: vi.fn(async () => true) }));
vi.mock("@/lib/tauri/links", () => ({ openWebUrl: vi.fn() }));
vi.mock("@/features/notifications/goToTerminal", async (original) => ({
  ...(await original<object>()),
  goToTerminal: vi.fn(),
}));
vi.mock("./launch", async (original) => ({
  ...(await original<object>()),
  launchIssue: vi.fn(async () => undefined),
}));

const OPEN = { name: "Open", category: "new" } as const;
const DOING = { name: "Doing", category: "indeterminate" } as const;
const REVIEW = { name: "Review", category: "indeterminate" } as const;
const DONE = { name: "Done", category: "done" } as const;

/** In the order in which they changed last, as Rust gives them. */
const ROWS = [
  jiraRow("ABC-1", { status: OPEN, title: "Çıkış yavaş" }),
  jiraRow("ABC-2", { status: DOING, title: "İş listesi", priority: "High" }),
  jiraRow("ABC-3", { status: DONE, title: "Install the tool" }),
  jiraRow("ABC-4", { status: REVIEW, title: "ISI ayarı", issueType: "Bug" }),
  jiraRow("ABC-5", { status: DOING, title: "İSTANBUL raporu" }),
];
const page = (more: Partial<JiraPage> = {}): JiraPage => ({
  ...jiraPage(),
  rows: ROWS,
  ...more,
});

let api: ReturnType<typeof fakeJiraApi>;
const jira = () => useJiraStore.getState();
const onClose = vi.fn();

async function show(target?: JiraTarget) {
  const user = userEvent.setup();
  const view = (at?: JiraTarget) => (
    <TooltipProvider>
      <input aria-label="Elsewhere" />
      <main tabIndex={-1}>
        <JiraView target={at} onClose={onClose} />
      </main>
    </TooltipProvider>
  );
  const { rerender, unmount, container } = render(view(target));
  await act(async () => undefined);
  return {
    user,
    unmount,
    container,
    retarget: async (at: JiraTarget) => {
      rerender(view(at));
      await act(async () => undefined);
    },
  };
}

const row = (key: string) =>
  screen.getByRole("button", { name: new RegExp(`${key}\\b`) });
const keysOfRows = () =>
  [...document.querySelectorAll<HTMLElement>("[data-issue]")].map(
    ({ dataset }) => dataset.issue,
  );
const search = () => screen.getByRole("textbox", { name: "Search issues" });
const detail = () => screen.queryByRole("complementary");
const hints = () => screen.getByTestId("jira-hints").textContent;

beforeEach(() => {
  // Hints and keys differ by system. Each test sees macOS, wherever it runs, unless
  // it asks for another one.
  vi.spyOn(detection, "detectDesktopPlatform").mockReturnValue("macos");
  resetJiraStoreForTests();
  api = fakeJiraApi();
  api.list.mockImplementation(async () => page());
  setJiraApi(api);
  onClose.mockReset();
  vi.mocked(openWebUrl).mockReset();
  vi.mocked(copyText).mockReset().mockResolvedValue(true);
  stubWorkspaceWidth(1200);
  useWorkspaceStore.setState({ activeWorkspaceId: "w1" });
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("groups", () => {
  it("groups without dates", async () => {
    const groups = groupIssues(ROWS, "");
    expect(groups.map((g) => g.status.name)).toEqual([
      "Doing",
      "Review",
      "Open",
      "Done",
    ]);
    expect(groups[0].rows.map(({ key }) => key)).toEqual(["ABC-2", "ABC-5"]);

    await show();
    expect(keysOfRows()).toEqual(["ABC-2", "ABC-5", "ABC-4", "ABC-1", "ABC-3"]);
    expect(
      screen.getAllByRole("heading").map(({ textContent }) => textContent),
    ).toEqual(["Doing 2", "Review 1", "Open 1", "Done 1"]);
    expect(document.querySelector("main time")).toBeNull();
  });

  it("does not mix statuses of the same name but another class", () => {
    const rows = [
      jiraRow("ABC-1", { status: { name: "Ready", category: "new" } }),
      jiraRow("XYZ-1", { status: { name: "Ready", category: "done" } }),
      jiraRow("XYZ-2", { status: { name: "ready", category: "new" } }),
    ];
    expect(groupIssues(rows, "").map((g) => g.rows.length)).toEqual([1, 1, 1]);
  });

  it.each([
    ["iş", ["ABC-2"]],
    ["istanbul", ["ABC-5"]],
    ["ısı", ["ABC-4"]],
    ["install", ["ABC-3"]],
    ["  INSTALL ", ["ABC-3"]],
    ["çıkış".normalize("NFD"), ["ABC-1"]],
    ["abc-4", ["ABC-4"]],
    ["nothing", []],
    [" ", ["ABC-2", "ABC-5", "ABC-4", "ABC-1", "ABC-3"]],
  ])("Turkish search: %s", (query, keys) => {
    const found = groupIssues(ROWS, query).flatMap((g) => g.rows);
    expect(found.map(({ key }) => key)).toEqual(keys);
  });
});

describe("the list", () => {
  it("names the others, not the user", async () => {
    api.list.mockResolvedValue(
      page({
        rows: [
          jiraRow("ABC-1", { assignee: "Me Myself" }),
          jiraRow("ABC-2", { assignee: "Ada Example", mine: false }),
          jiraRow("ABC-3", { assignee: null, mine: false }),
        ],
      }),
    );
    await show();
    expect(screen.queryByText("Me Myself")).toBeNull();
    expect(screen.getByText("Ada Example")).toBeVisible();
    expect(screen.getByText("Unassigned")).toBeVisible();
    // For who hears the rows, and only once each.
    expect(row("ABC-1")).toHaveAccessibleName("Medium Task ABC-1 Title of ABC-1");
    expect(row("ABC-2")).toHaveAccessibleName(
      "Medium Task ABC-2 Title of ABC-2 Ada Example",
    );
    expect(row("ABC-3")).toHaveAccessibleName(/ Unassigned$/);
    expect(row("ABC-2")).not.toHaveAccessibleDescription();
    // Where there is only room for the initials.
    expect(screen.getByText("AE").closest("[title]")).toHaveAttribute(
      "title",
      "Ada Example",
    );
  });

  it("tells what an unknown type is called where one points at it", async () => {
    api.list.mockResolvedValue(
      page({ rows: [jiraRow("ABC-1", { issueType: "Spike", priority: "P0" })] }),
    );
    const { user } = await show();
    for (const name of ["Spike", "P0"]) {
      const sign = screen.getByRole("img", { name });
      expect(sign.querySelector("title")).toHaveTextContent(name);
      // Nothing of the row lies over it.
      expect(row("ABC-1").className).not.toMatch(/(before|after):absolute/);
      expect(row("ABC-1")).toContainElement(sign);
    }
    await user.click(screen.getByRole("img", { name: "Spike" }));
    expect(jira().selected).toBe("ABC-1");
  });

  it("says how many it has, and that there are more", async () => {
    await act(() => i18n.changeLanguage("tr"));
    api.list.mockResolvedValue(
      page({
        rows: Array.from({ length: 200 }, (_, n) => jiraRow(`ABC-${n + 1}`)),
        more: true,
      }),
    );
    await show();
    expect(screen.getByText("İlk 200 iş gösteriliyor")).toBeVisible();
    expect(
      screen.getByRole("tab", { name: "Bana atananlar 200+" }),
    ).toBeVisible();
    expect(screen.getByRole("tab", { name: "Ekip" })).toBeVisible();
  });

  it("does not draw a row again when another one is chosen", async () => {
    const read = vi.fn(() => "Task");
    const watched = Object.defineProperty(jiraRow("ABC-3"), "issueType", {
      get: read,
    });
    api.list.mockResolvedValue(
      page({ rows: [jiraRow("ABC-1"), jiraRow("ABC-2"), watched] }),
    );
    const { user } = await show();
    await user.click(row("ABC-1"));
    const before = read.mock.calls.length;

    await user.click(row("ABC-2"));

    expect(jira().selected).toBe("ABC-2");
    expect(read).toHaveBeenCalledTimes(before);
  });

  it("changes between tabs, also with the keyboard", async () => {
    const { user } = await show();
    const mine = screen.getByRole("tab", { name: "Assigned to me 5" });
    expect(mine).toHaveAttribute("aria-selected", "true");
    act(() => mine.focus());

    await user.keyboard("{ArrowRight}");

    const team = screen.getByRole("tab", { name: "Team 5" });
    expect(team).toHaveFocus();
    expect(team).toHaveAttribute("aria-selected", "true");
    expect(api.list.mock.lastCall?.[1]).toBe("team");
    expect(screen.getByRole("tabpanel")).toHaveAccessibleName("Team 5");
  });

  it.each([
    [null, "The issues of your team in the projects you work in"],
    ["sprint", "All issues of the active sprints in your projects"],
    ["open", "All unfinished issues in your projects"],
  ] as const)("tells what the team is shown for %s", async (scope, tip) => {
    await show();
    act(() =>
      useJiraStore.setState(({ pages }) => ({
        pages: scope
          ? { ...pages, team: { value: teamPage(scope), at: Date.now() } }
          : pages,
      })),
    );
    act(() => screen.getByRole("tab", { name: /^Team/ }).focus());
    expect(screen.getByRole("tooltip")).toHaveTextContent(tip);
  });
});

describe("marks", () => {
  it.each([
    ["type", "Hata", "bug"],
    ["type", "BUG", "bug"],
    ["type", "Hikâye", "story"],
    ["type", "Alt görev", "subtask"],
    ["type", "Spike", "other"],
    ["priority", "En Yüksek", "highest"],
    ["priority", "HIGH", "high"],
    ["priority", "Düşük", "low"],
    ["priority", "P0", "other"],
  ] as const)("%s %s is drawn as %s", (kind, name, sign) => {
    render(<IssueMark kind={kind} name={name} />);
    expect(screen.getByRole("img", { name })).toHaveAttribute(
      "data-sign",
      sign,
    );
  });

  it("goes by the class of a status, whatever its name is", () => {
    const signs = (["new", "indeterminate", "done"] as const).map(
      (category) =>
        render(<IssueMark kind="status" name="X" category={category} />)
          .container.innerHTML,
    );
    expect(new Set(signs).size).toBe(3);
  });

  it("says nothing when there is no name", () => {
    render(<IssueMark kind="type" name={null} />);
    expect(screen.queryByRole("img")).toBeNull();
  });
});

describe("the keyboard", () => {
  it("goes through the rows and opens one beside them", async () => {
    stubWorkspaceWidth(861);
    const { user } = await show();
    await user.keyboard("{ArrowDown}");
    expect(row("ABC-2")).toHaveFocus();
    await user.keyboard("{ArrowUp}{ArrowDown}{ArrowDown}");
    expect(row("ABC-4")).toHaveFocus();
    expect(api.issue).not.toHaveBeenCalled();
    // One of them is reached with Tab, not each.
    expect(document.querySelectorAll("[data-issue][tabindex='0']")).toHaveLength(
      1,
    );

    await user.keyboard("{Enter}");

    expect(detail()).toHaveAccessibleName(/ABC-4/);
    expect(row("ABC-4")).toHaveFocus();
    expect(row("ABC-4")).toHaveAttribute("aria-current", "true");
    await user.keyboard("{End}");
    expect(row("ABC-3")).toHaveFocus();
    await user.keyboard("{Escape}");
    expect(detail()).toBeNull();
    // Where the user was, not where the closed one is.
    expect(row("ABC-3")).toHaveFocus();
  });

  it("keyboard and narrow detail", async () => {
    const resize = stubWorkspaceWidth(860);
    const { user } = await show();
    const list = screen.getByRole("tabpanel");
    await user.keyboard("{ArrowDown}{ArrowDown}{Enter}");

    expect(list.closest("[inert]")).not.toBeNull();
    expect(detail()).toContainElement(document.activeElement as HTMLElement);
    expect(hints()).toBe("Esc back to the list");
    await user.keyboard("/{ArrowDown}");
    expect(detail()).toContainElement(document.activeElement as HTMLElement);

    await user.keyboard("{Escape}");
    expect(detail()).toBeNull();
    expect(list.closest("[inert]")).toBeNull();
    expect(row("ABC-5")).toHaveFocus();
    expect(onClose).not.toHaveBeenCalled();

    await user.click(row("ABC-5"));
    expect(list.closest("[inert]")).not.toBeNull();
    resize(861);
    expect(list.closest("[inert]")).toBeNull();
    expect(detail()).not.toBeNull();
  });

  it("leaves the search, then the issue, then the view", async () => {
    const { user } = await show();
    await user.click(row("ABC-1"));
    await user.keyboard("/");
    expect(search()).toHaveFocus();
    await user.keyboard("a/b");
    expect(search()).toHaveValue("a/b");
    expect(screen.getByText("No issue matches “a/b”.")).toBeVisible();
    expect(hints()).toBe("Esc leave the search");

    await user.keyboard("{Escape}");
    expect(search()).toHaveValue("");
    expect(row("ABC-1")).toHaveFocus();
    expect(detail()).not.toBeNull();
    await user.keyboard("{Escape}");
    expect(detail()).toBeNull();
    expect(onClose).not.toHaveBeenCalled();

    await user.keyboard("{Escape>}");
    expect(onClose).toHaveBeenCalledTimes(1);
    // Held down, it would go on in the terminal behind the view.
    const onHeld = vi.fn();
    document.addEventListener("keydown", onHeld);
    fireEvent.keyDown(document.body, { key: "Escape", repeat: true });
    document.removeEventListener("keydown", onHeld);
    expect(onHeld).not.toHaveBeenCalled();
    await user.keyboard("{/Escape}");
  });

  it("goes from the search to what it has found", async () => {
    const { user } = await show();
    await user.keyboard("/ista{Enter}");
    expect(jira().selected).toBe("ABC-5");
    expect(row("ABC-5")).toHaveFocus();
    expect(search()).toHaveValue("ista");

    await user.clear(search());
    await user.keyboard("{ArrowDown}");
    expect(row("ABC-2")).toHaveFocus();
  });

  it.each(["List", "Board"])("opens once with a held Enter: %s", async (name) => {
    const { user } = await show();
    await user.click(screen.getByRole("button", { name }));
    const enter = (repeat: boolean) =>
      fireEvent.keyDown(row("ABC-1"), { key: "Enter", repeat });
    // The browser clicks the button for a key that nobody has prevented.
    expect(enter(false)).toBe(true);
    expect(enter(true)).toBe(false);
  });

  it("goes between the columns of the board", async () => {
    const { user } = await show();
    await user.click(screen.getByRole("button", { name: "Board" }));
    // As work goes on: from the left to the right.
    expect(keysOfRows()).toEqual(["ABC-1", "ABC-2", "ABC-5", "ABC-4", "ABC-3"]);

    act(() => row("ABC-2").focus());
    await user.keyboard("{ArrowDown}");
    expect(row("ABC-5")).toHaveFocus();
    await user.keyboard("{ArrowDown}");
    expect(row("ABC-5")).toHaveFocus();
    await user.keyboard("{ArrowRight}");
    expect(row("ABC-4")).toHaveFocus();
    await user.keyboard("{ArrowLeft}{ArrowLeft}");
    expect(row("ABC-1")).toHaveFocus();
    await user.keyboard("{Enter}");
    expect(jira().selected).toBe("ABC-1");
  });

  it("is left alone when it is for something else", async () => {
    const { user } = await show();
    await user.click(row("ABC-1"));
    const focused = document.activeElement;

    // A dialog or a menu on top.
    act(() => useOverlays.setState({ open: 1 }));
    await user.keyboard("{Escape}/");
    act(() => useOverlays.setState({ open: 0 }));
    // A shortcut.
    await user.keyboard("{Meta>}/{/Meta}{Control>}{Escape}{/Control}");
    expect(focused).toHaveFocus();
    expect(detail()).not.toBeNull();

    // A field beside the view.
    await user.click(screen.getByRole("textbox", { name: "Elsewhere" }));
    await user.keyboard("/{ArrowDown}{Escape}");
    expect(screen.getByRole("textbox", { name: "Elsewhere" })).toHaveValue("/");
    expect(detail()).not.toBeNull();

    // Escape and Enter that belong to an input method.
    act(() => search().focus());
    await user.keyboard("ist");
    for (const key of ["Enter", "Escape"]) {
      act(() => {
        search().dispatchEvent(
          new KeyboardEvent("keydown", { key, keyCode: 229, bubbles: true }),
        );
      });
    }
    expect(search()).toHaveValue("ist");
    expect(jira().selected).toBe("ABC-1");
  });

  it("stays at the issue that moves to another group", async () => {
    const { user } = await show();
    act(() => row("ABC-5").focus());
    api.list.mockResolvedValue(
      page({
        rows: ROWS.map((one) =>
          one.key === "ABC-5" ? { ...one, status: DONE } : one,
        ),
      }),
    );
    await act(() => jira().refresh(true));
    expect(row("ABC-5")).toHaveFocus();

    // And goes to the next one when it is gone.
    api.list.mockResolvedValue(page({ rows: ROWS.slice(0, 2) }));
    await act(() => jira().refresh(true));
    expect(row("ABC-1")).toHaveFocus();
    api.list.mockResolvedValue(page({ rows: [] }));
    await act(() => jira().refresh(true));
    await user.keyboard("{Escape}");
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

describe("an issue", () => {
  const rich = jiraIssue("ABC-1", {
    status: DOING,
    parent: { key: "ABC-90", title: "Payments" },
    reporter: "Grace Example",
    updated: "2020-03-04T10:00:00.000+0300",
    subtasks: [
      { key: "ABC-11", title: "First part", status: DONE },
      { key: "ABC-12", title: "Second part", status: OPEN },
    ],
    attachments: ["log.txt", "<b>.png"],
    comments: [
      {
        author: "Ada Example",
        created: "2020-03-05T10:00:00.000+0300",
        body: "Seen **twice**",
      },
    ],
  });
  const draw = (issue: JiraIssue) => {
    useJiraStore.setState({ context: jiraContext() });
    return render(
      <TooltipProvider>
        <IssueDetail issue={issue} />
      </TooltipProvider>,
    );
  };
  const withText = (description: string) => draw({ ...rich, description });

  it("safe detail", async () => {
    const { container } = withText(
      [
        "## Why",
        "<img src=x onerror=alert(1)> ![x](https://example.org/x.png)",
        "",
        "- **one** `two`",
        "",
        "```",
        "<script>alert(1)</script>",
        "```",
        "",
        "[page](https://example.org/page) [bad](javascript:alert)",
        "",
        "<iframe src=https://example.org></iframe>",
      ].join("\n"),
    );
    expect(container.querySelector("img,iframe,script")).toBeNull();
    expect(container).toHaveTextContent("<img src=x onerror=alert(1)>");
    expect(container).toHaveTextContent("<script>alert(1)</script>");
    expect(screen.getByRole("heading", { name: "Why" })).toBeVisible();
    expect(screen.getByText("one").tagName).toBe("STRONG");
    expect(screen.getByText("two").tagName).toBe("CODE");
    expect(screen.queryByRole("link", { name: "bad" })).toBeNull();
    expect(screen.getByText(/bad/)).toBeVisible();

    const link = screen.getByRole("link", { name: "page" });
    // Nothing can make the window of Terminus go there.
    expect(link).not.toHaveAttribute("href");
    await userEvent.click(link);
    expect(openWebUrl).toHaveBeenCalledWith("https://example.org/page");
    await userEvent.keyboard("{Enter}");
    expect(openWebUrl).toHaveBeenCalledTimes(2);
  });

  it("draws tables, which can be scrolled with the keyboard too", async () => {
    const { container } = withText(
      [
        "| Field | Kind | |",
        "| --- | --- | --- |",
        "| **name** | `a \\| b` | [page](https://example.org/page) |",
        "| short |",
        "",
        "---",
      ].join("\n"),
    );
    const table = screen.getByRole("table");
    const heads = within(table).getAllByRole("columnheader");
    expect(heads.map((head) => head.textContent)).toEqual(["Field", "Kind"]);
    const cells = within(table).getAllByRole("cell");
    expect(cells.map((cell) => cell.textContent)).toEqual(
      ["", "name", "a | b", "page", "short", ""],
    );
    // One takes the place of all that a row does not have.
    expect(cells.at(-1)).toHaveAttribute("colspan", "2");
    expect(within(table).getByText("name").tagName).toBe("STRONG");
    expect(within(table).getByText("a | b").tagName).toBe("CODE");
    expect(container.querySelector("hr")).toBeInTheDocument();

    // After the button of the status.
    await userEvent.tab();
    await userEvent.tab();
    const box = screen.getByRole("group", { name: "Table" });
    expect(box).toHaveFocus();
    expect(box).toContainElement(table);
    await userEvent.tab();
    expect(within(table).getByRole("link", { name: "page" })).toHaveFocus();
  });

  it("has a scroll bar only below a table that is too wide", () => {
    const observers: (() => void)[] = [];
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(callback: () => void) {
          observers.push(callback);
        }
        observe() {}
        disconnect() {}
      },
    );
    const table = vi.spyOn(HTMLElement.prototype, "scrollWidth", "get");
    const room = vi.spyOn(HTMLElement.prototype, "clientWidth", "get");
    table.mockReturnValue(700);
    room.mockReturnValue(400);
    withText("| a |\n| --- |\n| b |");
    const box = screen.getByRole("group", { name: "Table" });
    expect(box).toHaveClass("overflow-x-scroll");

    // Both are rounded, not always to the same side.
    room.mockReturnValue(699);
    act(() => observers.forEach((measure) => measure()));
    expect(box).toHaveClass("overflow-x-hidden");
  });

  it("draws no more cells of a table than it has", () => {
    const line = (cells: number, words: string) =>
      `|${` ${words} |`.repeat(cells)}`;
    const { container } = withText(
      [line(500, "a"), line(500, "---"), ...Array(300).fill("| b |")].join(
        "\n",
      ),
    );
    expect(container.querySelectorAll("th, td")).toHaveLength(500 + 2 * 300);
  });

  it("draws lists that are far too deep", () => {
    const deep = Array.from(
      { length: 1_000 },
      (_, depth) => `${"   ".repeat(depth)}1. a`,
    ).join("\n");
    for (const text of ["- ".repeat(50_000), "1. - ".repeat(50_000), deep]) {
      const { container, unmount } = withText(text);
      const lists = container.querySelectorAll("section ul, section ol");
      expect(lists.length).toBeGreaterThan(10);
      expect(lists.length).toBeLessThanOrEqual(40);
      unmount();
    }
  });

  it("tells where a link leads, also with the keyboard", async () => {
    withText("[https://bank.example](https://example.org/other)");
    // After the button of the status.
    await userEvent.tab();
    await userEvent.tab();
    expect(screen.getByRole("link")).toHaveFocus();
    expect(screen.getByRole("tooltip")).toHaveTextContent(
      "https://example.org/other",
    );
  });

  it.each([
    // The first letter is a Cyrillic one.
    ["https://\u0430pple.com/id", "xn--pple-43d.com"],
    ["https://bank.example@evil.example/a", "evil.example"],
    ["https://bank.example:443@evil.example:8080/a", "evil.example:8080"],
    ["https://example.org/a?b=https://\u0430pple.com", null],
    ["https://Example.org", null],
    ["https://example.org:443/a", null],
  ])("says which site opens for %s", async (url, host) => {
    withText(`[page](${url})`);
    await userEvent.tab();
    await userEvent.tab();
    const tip = screen.getByRole("tooltip");
    expect(tip).toHaveTextContent(url);
    if (host) expect(tip).toHaveTextContent(`Site that opens: ${host}`);
    else expect(tip).not.toHaveTextContent("Site that opens");
  });

  it.each([
    ["is a minute ahead of this computer", 60_000, "just now"],
    ["is days ahead", 3 * 86_400_000, "Mar 8, 2020"],
  ])("does not call a time just now that %s", (_, ahead, shown) => {
    vi.useFakeTimers({ now: Date.parse("2020-03-05T12:00:00Z") });
    try {
      useJiraStore.setState({ context: jiraContext() });
      const created = new Date(Date.now() + ahead).toISOString();
      const comments = [{ author: "Ada Example", created, body: "a" }];
      draw({ ...rich, comments });
      expect(document.querySelector("time")).toHaveTextContent(shown);
    } finally {
      vi.useRealTimers();
    }
  });

  it("shows a comment also when nobody knows from when it is", () => {
    const comments = [{ author: "Ada Example", created: null, body: "Seen" }];
    const { container } = draw(jiraIssue("ABC-1", { comments }));
    expect(screen.getByText("Seen")).toBeVisible();
    expect(screen.getByText("Ada Example")).toBeVisible();
    expect(container.querySelector("time")).toBeNull();
  });

  it("says that the newest comments are missing, and reads them again", async () => {
    const some = (count: number) =>
      Array.from({ length: count }, (_, index) => ({
        author: "Ada Example",
        created: null,
        body: `Comment ${index + 1}`,
      }));
    const missing = "Newer comments could not be read.";
    api.issue.mockResolvedValue(
      jiraIssue("ABC-1", { comments: some(20), lacksComments: true }),
    );
    const { user } = await show();
    await user.click(row("ABC-1"));
    const pane = within(detail()!);
    const comments = () =>
      pane.getByRole("heading", { name: /^Comments/ }).textContent;
    expect(pane.getByText(missing)).toBeVisible();
    // They are not the latest ones.
    expect(comments()).toBe("Comments20");

    let answer: (issue: JiraIssue) => void = () => undefined;
    api.issue.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    const retry = pane.getByRole("button", { name: "Retry" });
    await user.click(retry);
    expect(retry).toHaveAttribute("aria-disabled", "true");
    await user.click(retry);
    expect(api.issue).toHaveBeenCalledTimes(2);
    await act(async () => answer(jiraIssue("ABC-1", { comments: some(20) })));
    expect(pane.queryByText(missing)).toBeNull();
    expect(comments()).toBe("Commentslatest 20");
    expect(screen.getByRole("group", { name: "ABC-1" })).toHaveFocus();
  });

  it("says so also when there are no comments at all", () => {
    draw(jiraIssue("ABC-1", { lacksComments: true }));
    expect(screen.getByRole("heading", { name: "Comments" })).toBeVisible();
    expect(screen.getByText("Newer comments could not be read.")).toBeVisible();
  });

  it("names the language of code, and shows no mark for none", () => {
    withText("```rust\nlet a = 1;\n```\n\n```\nplain\n```");
    const [first, second] = document.querySelectorAll("pre");
    expect(first).toHaveTextContent(/^let a = 1;$/);
    expect(first.previousElementSibling).toHaveTextContent(/^rust$/);
    expect(second.previousElementSibling).toBeNull();
  });

  it("shows the whole name of an attachment", () => {
    const name = `${"a very long name ".repeat(8)}then something else.txt`;
    draw({ ...rich, attachments: [name] });
    const shown = screen.getByText(name);
    expect(shown).not.toHaveClass("truncate");
    expect(shown.closest("li")).not.toHaveAttribute("title");
  });

  it("lets the name of a status turn nothing around it", async () => {
    // It turns what follows, and is sent as it is.
    const turned = { name: "\u202eDoing", category: "indeterminate" } as const;
    const rows = [jiraRow("ABC-1", { status: turned })];
    api.list.mockResolvedValue(page({ rows }));
    let answer: (issue: JiraIssue) => void = () => undefined;
    api.issue.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    api.statuses.mockResolvedValue([turned, DONE]);
    const { user } = await show();
    const isAlone = () => {
      const shown = screen.getAllByText(turned.name, { ignore: ".sr-only" });
      for (const name of shown) expect(name.closest("bdi")).not.toBeNull();
      return shown.length;
    };
    await user.click(row("ABC-1"));
    // Over the issues, and in the issue, also while that is read.
    expect(isAlone()).toBe(2);
    await act(async () => answer(jiraIssue("ABC-1", { status: turned })));
    expect(isAlone()).toBe(2);
    await user.click(screen.getByRole("button", { name: "Board" }));
    expect(isAlone()).toBe(2);
    await act(() => jira().chooseStatus("ABC-1"));
    expect(isAlone()).toBeGreaterThan(2);
  });

  it("leaves to Jira what cannot be shown", async () => {
    withText("a\n\n[[jira:unsupported]]\n\n[[jira:unsupported]]");
    const note = screen.getByText(/cannot be shown here/);
    expect(note).toBeVisible();

    await userEvent.click(screen.getByRole("link", { name: "Open in Jira" }));

    expect(openWebUrl).toHaveBeenCalledWith(`${SITE}/browse/ABC-1`);
  });

  it("shows all that belongs to it", () => {
    const { container } = withText("");
    expect(screen.getByText("No description.")).toBeVisible();
    for (const text of [
      "Doing",
      "Medium",
      "Payments",
      "Grace Example",
      "1 of 2 done",
      "First part",
      "log.txt",
      "<b>.png",
      "Ada Example",
      "twice",
    ]) {
      expect(screen.getByText(text)).toBeVisible();
    }
    expect(
      [...container.querySelectorAll("time")].map((one) => one.textContent),
    ).toEqual(["Mar 5, 2020"]);
  });

  it("leaves out what it does not have", () => {
    draw(jiraIssue("ABC-1", { priority: null }));
    for (const text of [
      "Priority",
      "Parent",
      "Reporter",
      "Subtasks",
      "Attachments",
      "Comments",
    ]) {
      expect(screen.queryByText(text)).toBeNull();
    }
  });

  it("is opened in Jira, and its address copied", async () => {
    api.issue.mockResolvedValue(rich);
    const { user } = await show();
    await user.click(row("ABC-1"));
    expect(detail()?.querySelector("time")).toHaveTextContent("Mar 4, 2020");

    await user.click(screen.getByRole("button", { name: "Open in Jira" }));
    expect(openWebUrl).toHaveBeenCalledWith(`${SITE}/browse/ABC-1`);
    await user.click(screen.getByRole("button", { name: "Copy link" }));
    expect(copyText).toHaveBeenCalledWith(`${SITE}/browse/ABC-1`);

    await user.click(screen.getByRole("button", { name: "Close" }));
    expect(detail()).toBeNull();
    expect(row("ABC-1")).toHaveFocus();
  });

  it("shows what the list knows until it is read", async () => {
    let answer: (issue: JiraIssue) => void = () => undefined;
    api.issue.mockReturnValue(
      new Promise((resolve) => {
        answer = resolve;
      }),
    );
    const { user } = await show();
    await user.click(row("ABC-4"));
    const pane = within(detail() as HTMLElement);
    expect(pane.getByRole("heading", { name: "ISI ayarı" })).toBeVisible();
    expect(pane.getByText("Review")).toBeVisible();
    expect(pane.getByText("Reading the issue…")).toHaveRole("status");

    await act(async () => answer(jiraIssue("ABC-4", { title: "New title" })));
    expect(pane.getByRole("heading", { name: "New title" })).toBeVisible();
    expect(pane.queryByText("Reading the issue…")).toBeNull();
  });

  it("is not drawn again while the user searches", async () => {
    const read = vi.fn(() => []);
    const issue = jiraIssue("ABC-1");
    api.issue.mockResolvedValue(
      Object.defineProperty(issue, "attachments", { get: read }),
    );
    const { user } = await show();
    await user.click(row("ABC-1"));
    await user.click(search());
    const before = read.mock.calls.length;
    expect(before).toBeGreaterThan(0);

    await user.keyboard("ista");

    expect(keysOfRows()).toEqual(["ABC-5"]);
    expect(read).toHaveBeenCalledTimes(before);
  });

  it("says why it could not be read, also when the list could not", async () => {
    const { user } = await show();
    api.issue.mockRejectedValue(jiraError("JIRA_RESPONSE"));
    api.list.mockRejectedValue(jiraError("JIRA_TIMEOUT"));
    await user.click(row("ABC-1"));
    await act(() => jira().refresh(true));

    const pane = within(detail() as HTMLElement);
    expect(pane.getByRole("alert")).toHaveTextContent("acli said JIRA_RESPONSE");
    expect(pane.queryByText(/not been read/)).toBeNull();
    expect(screen.getAllByRole("alert")).toHaveLength(2);
    expect(screen.getAllByRole("alert")[0]).toHaveTextContent(
      "Jira did not answer in time.",
    );
  });

  it("says in its own place why it could not be read", async () => {
    api.issue.mockRejectedValueOnce(jiraError("JIRA_RESPONSE"));
    const { user } = await show();
    await user.click(row("ABC-1"));
    const alert = screen.getByRole("alert");
    expect(detail()).toContainElement(alert);
    expect(alert).toHaveTextContent("acli said JIRA_RESPONSE");

    await user.click(within(alert).getByRole("button", { name: "Retry" }));

    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByText("Description of ABC-1")).toBeVisible();
  });
});

describe("giving an issue to Claude", () => {
  const box = () => screen.queryByRole("region", { name: "Give to Claude" });
  const note = () => screen.getByRole("textbox", { name: "Note to Claude" });
  /** Named alike in every row, so by what describes it. */
  const giveButton = (key: string) =>
    screen.queryByRole("button", {
      name: "Give to Claude",
      description: new RegExp(`${key}\\b`),
    });
  /** An issue that is read when the test says so. */
  const readLater = () => {
    let arrive = () => undefined as void;
    api.issue.mockImplementationOnce(
      (_context, key) =>
        new Promise((resolve) => (arrive = () => resolve(jiraIssue(key)))),
    );
    return () => act(async () => arrive());
  };

  it("is offered for the user's own issues that are not finished", async () => {
    const rows = [
      jiraRow("ABC-1"),
      jiraRow("ABC-2", { mine: false }),
      jiraRow("ABC-3", { status: DONE }),
    ];
    api.list.mockResolvedValue(page({ rows }));
    const { user } = await show();
    for (const name of ["List", "Board"]) {
      await user.click(screen.getByRole("button", { name }));
      for (const { key } of rows) {
        const isGiven = key === "ABC-1";
        expect(Boolean(giveButton(key))).toBe(isGiven);
        await user.click(row(key));
        expect(Boolean(box())).toBe(isGiven);
        // Beside the box it would do nothing more.
        expect(giveButton(key)).toBeNull();
        await user.keyboard("{Escape}");
      }
    }
    // One that no list has.
    await act(() => jira().select("ABC-9"));
    expect(detail()).toHaveTextContent("Description of ABC-9");
    expect(box()).toBeNull();
  });

  it("goes by the tab that knows the issue, and by what was read of it", async () => {
    api.list.mockImplementation(async (_context, tab) =>
      page({ rows: [jiraRow(tab === "assigned" ? "ABC-1" : "ABC-2")] }),
    );
    await show();
    await act(() => jira().select("ABC-1"));
    await act(() => jira().changeTab("team"));
    expect(box()).toBeVisible();
    // Finished since the list was read.
    api.issue.mockResolvedValue(jiraIssue("ABC-1", { status: DONE }));
    await act(() => jira().refresh(true));
    expect(box()).toBeNull();
  });

  it("goes by whose the issue itself is, when that is known", async () => {
    api.issue.mockImplementation(async (_context, key) =>
      // The first one was given to somebody else since the list was read.
      jiraIssue(key, { mine: key === "ABC-9" }),
    );
    await show();
    await act(() => jira().select("ABC-1"));
    expect(detail()).toHaveTextContent("Description of ABC-1");
    expect(box()).toBeNull();
    // In no list, such as one from the header of a terminal.
    await act(() => jira().select("ABC-9"));
    expect(box()).toBeVisible();
  });

  it("opens the box from a row and writes there", async () => {
    const { user } = await show();
    const arrive = readLater();
    await user.click(giveButton("ABC-1")!);
    expect(jira().selected).toBe("ABC-1");
    expect(row("ABC-1")).toHaveFocus();
    await arrive();
    expect(note()).toHaveFocus();

    // Nothing of what is written does something in the view.
    await user.keyboard("a/b{Enter}{ArrowUp}{ArrowDown}{Home}{End}c");
    expect(note()).toHaveValue("a/b\nc");
    expect(jira().selected).toBe("ABC-1");
    expect(hints()).toBe("Esc close the issue");

    await user.keyboard("{Escape}");
    expect(detail()).toBeNull();
    expect(row("ABC-1")).toHaveFocus();
    await user.keyboard("{Enter}");
    expect(note()).toHaveValue("a/b\nc");
    expect(row("ABC-1")).toHaveFocus();
  });

  it("does not take the keyboard from who has gone on meanwhile", async () => {
    const { user } = await show();
    const arrive = readLater();
    await user.click(giveButton("ABC-1")!);
    await user.keyboard("/ab");
    await arrive();
    expect(note()).toBeVisible();
    expect(search()).toHaveFocus();
    expect(jira().giving).toBeNull();
  });

  it("is reached with the keyboard from the row that has it", async () => {
    const { user } = await show();
    for (const name of ["List", "Board"]) {
      await user.click(screen.getByRole("button", { name }));
      act(() => row("ABC-5").focus());
      await user.keyboard("{Tab}");
      expect(giveButton("ABC-5")).toHaveFocus();
      // Not one after the other through the whole list.
      await user.keyboard("{Tab}");
      expect(document.activeElement).not.toHaveAccessibleName("Give to Claude");
      act(() => giveButton("ABC-5")!.focus());
      await user.keyboard("{Enter}");
      expect(note()).toHaveFocus();
      await user.keyboard("{Escape}");
    }
  });

  it("goes back from the text to the note and then to the row", async () => {
    stubWorkspaceWidth(860);
    const { user } = await show();
    await user.click(giveButton("ABC-1")!);
    expect(note()).toHaveFocus();
    expect(hints()).toBe("Esc back to the list");
    await user.click(screen.getByRole("button", { name: "Text to be sent" }));
    expect(hints()).toBe("Esc back to the short form");
    await user.keyboard("{Escape}");
    expect(hints()).toBe("Esc back to the list");
    expect(note()).toHaveFocus();
    await user.keyboard("{Escape}");
    expect(detail()).toBeNull();
    expect(row("ABC-1")).toHaveFocus();
    expect(onClose).not.toHaveBeenCalled();
  });

  it("names the key for it where that works", async () => {
    vi.spyOn(detection, "detectDesktopPlatform").mockReturnValue("windows");
    const give = "Ctrl+↵ copy the text";
    const { user } = await show();
    expect(hints()).not.toContain(give);
    const arrive = readLater();
    await user.click(row("ABC-1"));
    // The box is not there yet.
    expect(hints()).not.toContain(give);
    await arrive();
    expect(hints()).toBe(
      `↑↓ move ↵ open ${give} / search Esc close the issue`,
    );
    await user.keyboard("{Control>}{Enter}{/Control}");
    expect(copyText).toHaveBeenCalledTimes(1);

    // From another row it does nothing.
    await user.keyboard("{ArrowDown}");
    expect(hints()).not.toContain(give);
    await user.keyboard("{Control>}{Enter}{/Control}");
    await user.click(search());
    expect(hints()).not.toContain(give);
    await user.click(screen.getByRole("button", { name: "Open in Jira" }));
    expect(hints()).toBe("/ search Esc close the issue");
    expect(copyText).toHaveBeenCalledTimes(1);

    act(() => screen.getByRole("radio", { name: "Implement" }).focus());
    expect(hints()).toBe(`${give} / search Esc close the issue`);
    await user.click(note());
    expect(hints()).toBe(`${give} Esc close the issue`);
    await user.click(screen.getByRole("button", { name: "Text to be sent" }));
    expect(hints()).toBe(`${give} Esc back to the short form`);
    fireEvent.change(screen.getByRole("textbox", { name: "Text for Claude" }), {
      target: { value: " " },
    });
    expect(hints()).toBe("Esc back to the short form");
  });

  it("names the key also where the issue covers all else", async () => {
    vi.spyOn(detection, "detectDesktopPlatform").mockReturnValue("windows");
    stubWorkspaceWidth(860);
    const { user } = await show();
    await user.click(row("ABC-1"));
    expect(hints()).toBe("Ctrl+↵ copy the text Esc back to the list");
    await user.keyboard("{Control>}{Enter}{/Control}");
    expect(copyText).toHaveBeenCalledTimes(1);
    await user.keyboard("{Escape}");
    await user.click(row("ABC-3"));
    expect(hints()).toBe("Esc back to the list");
  });

  it("says what Escape does after the button has closed the text", async () => {
    const { user } = await show();
    await user.click(giveButton("ABC-1")!);
    await user.click(screen.getByRole("button", { name: "Text to be sent" }));
    await user.keyboard("x");
    await user.click(screen.getByRole("button", { name: "Back to the short form" }));
    expect(hints()).toBe("/ search Esc close the issue");
    await user.keyboard("{Escape}");
    expect(detail()).toBeNull();
  });
});

describe("nothing to show", () => {
  it("empty is not failure", async () => {
    api.list.mockResolvedValueOnce(jiraPage());
    const { user } = await show();
    expect(
      screen.getByText("No open issues are assigned to you."),
    ).toBeVisible();
    expect(screen.queryByRole("alert")).toBeNull();

    api.list.mockResolvedValueOnce({ ...jiraPage(), noProjects: true });
    await user.click(
      screen.getByRole("button", { name: "Go to the issues of the team" }),
    );
    expect(jira().tab).toBe("team");
    expect(screen.getByText(/No issue was ever assigned to you/)).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Open in Jira" }));
    expect(openWebUrl).toHaveBeenCalledWith(SITE);

    for (const [scope, nothing, link] of [
      [
        "sprint",
        "There are no issues in the active sprint.",
        "Go to the active sprint",
      ],
      [
        "open",
        "There are no open issues in your projects.",
        "Go to the open issues of the team",
      ],
    ] as const) {
      api.list.mockResolvedValueOnce(teamPage(scope));
      await act(() => jira().refresh(true));
      expect(screen.getByText(nothing)).toBeVisible();
      await user.click(screen.getByRole("tab", { name: /^Assigned/ }));
      await user.click(screen.getByRole("button", { name: link }));
      expect(jira().tab).toBe("team");
    }
  });

  it("is not claimed of a list that could not be read", async () => {
    const { user } = await show();
    api.list.mockRejectedValueOnce(jiraError("JIRA_NETWORK"));
    await user.click(screen.getByRole("tab", { name: "Team" }));
    expect(screen.queryByText(/There are no/)).toBeNull();
    expect(
      screen.getByText("This list has not been read yet."),
    ).toBeVisible();
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Jira could not be reached.",
    );
  });

  it("asks for the connection before anything was read", async () => {
    api.check.mockRejectedValueOnce(jiraError("JIRA_AUTH"));
    const { user } = await show();
    expect(screen.getByText("Connect to Jira")).toBeVisible();
    expect(screen.queryByRole("tab")).toBeNull();
    await user.keyboard("{Escape}");
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

describe("what was read before", () => {
  it("stays when it cannot be read again", async () => {
    const { user } = await show();
    api.list.mockRejectedValueOnce(jiraError("JIRA_TIMEOUT"));
    await user.click(screen.getByRole("button", { name: "Refresh" }));
    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent("Jira did not answer in time.");
    expect(keysOfRows()).toHaveLength(5);
    expect(screen.queryByText(/Connection lost/)).toBeNull();

    await user.click(within(alert).getByRole("button", { name: "Retry" }));
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("is marked when the login is lost, and offers to log in", async () => {
    const { user } = await show();
    await user.click(row("ABC-1"));
    api.list.mockRejectedValueOnce(jiraError("JIRA_AUTH"));
    await act(() => jira().refresh(true));

    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent("Connection lost");
    expect(within(alert).getByText("acli jira auth login --web")).toBeVisible();
    expect(within(alert).getByRole("button", { name: "Log in" })).toBeEnabled();
    expect(keysOfRows()).toHaveLength(5);
    expect(screen.getByText("Description of ABC-1")).toBeVisible();

    await user.click(row("ABC-2"));
    expect(api.issue).toHaveBeenCalledTimes(2);
    const pane = within(detail() as HTMLElement);
    expect(pane.getByText(/not been read/)).toBeVisible();
  });

  it("offers that also where the issue covers all else", async () => {
    stubWorkspaceWidth(600);
    const { user } = await show();
    await user.click(row("ABC-1"));
    api.list.mockRejectedValueOnce(jiraError("JIRA_AUTH"));
    await act(() => jira().refresh(true));

    const pane = within(detail() as HTMLElement);
    expect(pane.getByRole("alert")).toHaveTextContent("Connection lost");
    expect(pane.getByRole("button", { name: "Log in" })).toBeEnabled();
    expect(pane.getByText("Description of ABC-1")).toBeVisible();
  });

  it("is read again when the window comes back, while the view is there", async () => {
    const { unmount } = await show();
    const { refresh: real } = jira();
    const refresh = vi.fn(async () => undefined);
    useJiraStore.setState({ refresh });
    window.dispatchEvent(new Event("focus"));
    expect(refresh).toHaveBeenCalledExactlyOnceWith(false);
    unmount();
    window.dispatchEvent(new Event("focus"));
    expect(refresh).toHaveBeenCalledTimes(1);
    useJiraStore.setState({ refresh: real });
  });
});

describe("a target", () => {
  it("is opened, and another one after it", async () => {
    const { retarget, unmount } = await show({ site: SITE, key: "ABC-7" });
    expect(detail()).toHaveAccessibleName(/ABC-7/);
    await retarget({ site: SITE, key: "ABC-1" });
    expect(detail()).toHaveAccessibleName(/ABC-1/);
    expect(api.list).toHaveBeenCalledTimes(1);

    unmount();
    await act(() => jira().refresh(true));
    expect(api.list).toHaveBeenCalledTimes(1);
    expect(api.cancel).toHaveBeenCalled();
  });

  it("of another site is only named", async () => {
    const { user } = await show({ site: OTHER_SITE, key: "ABC-1" });
    const note = screen.getByRole("alert");
    expect(note).toHaveTextContent("ABC-1");
    expect(note).toHaveTextContent("other.atlassian.net");
    expect(api.issue).not.toHaveBeenCalled();
    expect(detail()).toBeNull();
    expect(keysOfRows()).toHaveLength(5);

    await user.click(within(note).getByRole("button", { name: "Close" }));
    expect(screen.queryByRole("alert")).toBeNull();
  });
});

describe("an issue that Claude works on", () => {
  const start = () => screen.getByRole("button", { name: /^Start/ });
  const note = () => screen.getByRole("textbox", { name: "Note to Claude" });
  const box = () => screen.queryByRole("region", { name: "Give to Claude" });
  const work = () =>
    screen.queryByRole("region", { name: "Terminal of this issue" });
  const place = (key: string) => row(key).closest("li")!;
  const inPlace = (key: string) =>
    within(place(key))
      .getAllByRole("button")
      .map((one) => one.getAttribute("aria-label"))
      .filter(Boolean);
  const LINKED = "Go to terminal: Refunds, Not started yet";
  const memory = () => useSessionMemory.getState();
  /** What the program in the linked terminal is, null for its shell alone. */
  const runs = (program: string | null, sessionId = "t1") =>
    act(() => {
      const terminal = useTerminalStore.getState();
      terminal.ensureSession(sessionId, "shop");
      terminal.markRunning(sessionId);
      terminal.setForegroundProcessTitle(sessionId, program);
    });
  type Reported = "working" | "blocked" | "finished" | "failed";
  /** What Claude says about itself there, and whether the user has seen it. */
  const reports = (state: Reported, isSeen = false) =>
    act(() => {
      const program = { state, message: null, since: Date.now() };
      useAttentionStore.setState({
        programs: { t1: program },
        waiting: isSeen || state === "working" ? {} : { t1: state },
      });
    });
  /** What the user has not seen there, whatever Claude does now. */
  const waits = (reason: AttentionReason) =>
    act(() => useAttentionStore.setState({ waiting: { t1: reason } }));
  const link = (key: string, terminal = "t1") =>
    act(
      () =>
        void memory().linkIssue(terminal, { site: SITE, key, title: key }, null),
    );
  const starts = (key: string, terminal: string | null, since = Date.now()) =>
    act(() =>
      useJiraStore.setState({
        starting: { [issueId({ site: SITE, key })]: { terminal, since } },
      }),
    );
  const fail = (key: string, reason: string, terminal: string | null) => {
    useJiraStore.setState({ starting: {} });
    noteFailure({ site: SITE, key }, { reason, terminal });
  };
  const failsWith = (...why: Parameters<typeof fail>) => act(() => fail(...why));

  beforeEach(() => {
    vi.mocked(goToTerminal).mockReset();
    vi.mocked(launchIssue).mockReset().mockResolvedValue(undefined);
    resetSessionMemoryForTests();
    resetTerminalStoreForTests();
    resetAttentionForTests();
    setClaudeApi(fakeClaudeApi());
    setSessionMemoryApi({ saveSetting: async () => undefined });
    vi.spyOn(detection, "detectDesktopPlatform").mockReturnValue("macos");
    useProjectStore.setState({
      projects: [
        {
          id: "shop",
          canonicalPath: "/work/shop",
          displayName: "shop",
          color: "#2DD4BF",
          lastActiveWorkspaceId: null,
          createdAt: 1,
          updatedAt: 1,
        },
      ],
    });
    useWorkspaceStore.setState({
      workspaces: ["t1", "t2"].map((id) => ({
        id: `w-${id}`,
        projectId: "shop",
        name: id,
        rootJson: JSON.stringify(
          createTerminalLeaf(id, { titleOverride: "Refunds" }),
        ),
        activePaneId: id,
        position: 0,
        createdAt: 1,
        updatedAt: 1,
        initialized: true,
      })),
    });
  });
  afterEach(() => {
    useProjectStore.setState({ projects: [] });
    useWorkspaceStore.setState({ workspaces: [] });
    resetSessionMemoryForTests();
    resetTerminalStoreForTests();
    resetAttentionForTests();
    resetClaudeResumeForTests();
  });

  it("shows its terminal in the row and on the card, and leads there", async () => {
    const rows = [
      jiraRow("ABC-1"),
      jiraRow("ABC-2", { mine: false }),
      jiraRow("ABC-3"),
    ];
    api.list.mockResolvedValue(page({ rows }));
    const { user } = await show();
    link("ABC-1");
    link("ABC-2", "t2");
    for (const name of ["List", "Board"]) {
      await user.click(screen.getByRole("button", { name }));
      expect(inPlace("ABC-1")).toEqual([LINKED]);
      // Also the issue of somebody else.
      expect(inPlace("ABC-2")).toEqual([LINKED]);
      expect(inPlace("ABC-3")).toEqual(["Give to Claude"]);
      vi.mocked(goToTerminal).mockReset();
      await user.click(
        within(place("ABC-2")).getByRole("button", { name: LINKED }),
      );
      expect(goToTerminal).toHaveBeenCalledExactlyOnceWith("t2");
      expect(jira().selected).toBeNull();
      // It is there also when the issue is chosen.
      await user.click(row("ABC-1"));
      expect(inPlace("ABC-1")).toEqual([LINKED]);
      expect(work()).toBeVisible();
      expect(box()).toBeNull();
      await user.keyboard("{Escape}");
      // Only that of the row that Tab goes to is reached with it.
      act(() => row("ABC-1").focus());
      await user.keyboard("{Tab}");
      expect(place("ABC-1")).toContainElement(
        document.activeElement as HTMLElement,
      );
      await user.keyboard("{Tab}");
      expect(place("ABC-2")).not.toContainElement(
        document.activeElement as HTMLElement,
      );
    }
  });

  it("still says whose it is when somebody else has it", async () => {
    const name = "Bora Example";
    const rows = [
      jiraRow("ABC-1"),
      jiraRow("ABC-2", { mine: false, assignee: name }),
      jiraRow("ABC-3", { mine: false, assignee: null }),
    ];
    api.list.mockResolvedValue(page({ rows }));
    await show();
    for (const [key, id] of [["ABC-1", "t1"], ["ABC-2", "t2"], ["ABC-3", "t3"]]) {
      link(key, id);
    }
    // The name of the row has it, and the mouse over it shows it.
    expect(row("ABC-2")).toHaveAccessibleName(/Bora Example$/);
    expect(within(row("ABC-2")).getByTitle(name)).toHaveTextContent("BE");
    expect(row("ABC-1")).not.toHaveAccessibleName(/Ada/);
    expect(row("ABC-3")).toHaveAccessibleName(/Title of ABC-3$/);
  });

  it("does not take one of another site for it", async () => {
    await show();
    act(
      () =>
        void memory().linkIssue(
          "t1",
          { site: OTHER_SITE, key: "ABC-1", title: "Another" },
          null,
        ),
    );
    expect(inPlace("ABC-1")).toEqual(["Give to Claude"]);
  });

  it("gives the issue as it was read, in place of no other terminal", async () => {
    api.issue.mockResolvedValue(jiraIssue("ABC-1", { title: "Read title" }));
    const { user } = await show();
    await user.click(row("ABC-1"));
    await user.type(note(), "Hello");
    act(() => {
      jira().setDraft("ABC-1", {
        ...jira().drafts["ABC-1"]!,
        projectId: "shop",
      });
    });
    await user.click(start());
    expect(launchIssue).toHaveBeenCalledExactlyOnceWith(
      { site: SITE, key: "ABC-1", title: "Read title" },
      "shop",
      expect.stringContaining("Hello"),
      null,
    );
  });

  it("is not given from the question of another card", async () => {
    const { user } = await show();
    act(() => jira().setBoard(true));
    await user.click(row("ABC-1"));
    await user.type(note(), "Hello");
    act(() => {
      jira().setDraft("ABC-1", {
        ...jira().drafts["ABC-1"]!,
        projectId: "shop",
      });
    });
    api.move.mockReturnValueOnce(new Promise(() => undefined));
    const give = () => user.keyboard("{Meta>}{Enter}{/Meta}");
    act(() => jira().putCard("ABC-2", STATUSES[1]));
    await user.click(
      within(place("ABC-2")).getByRole("button", { name: "Change" }),
    );
    expect(within(place("ABC-2")).getByRole("status")).toHaveFocus();
    await give();
    expect(launchIssue).not.toHaveBeenCalled();
    expect(screen.getByTestId("jira-hints")).not.toHaveTextContent("Claude");
    // From the issue itself, it is.
    act(() => row("ABC-1").focus());
    await give();
    expect(launchIssue).toHaveBeenCalledOnce();
  });

  it("is given once while Claude starts, wherever one looks", async () => {
    const { user } = await show();
    await user.click(row("ABC-1"));
    expect(box()).toBeVisible();
    starts("ABC-1", null);
    expect(box()).toBeNull();
    expect(work()).toHaveTextContent("Claude is starting");
    expect(
      within(work()!).getByRole("button", { name: "Go to terminal" }),
    ).toBeDisabled();
    starts("ABC-1", "t1");
    await user.keyboard("{Meta>}{Enter}{/Meta}");
    expect(launchIssue).not.toHaveBeenCalled();
    for (const name of ["List", "Board"]) {
      await user.click(screen.getByRole("button", { name }));
      expect(inPlace("ABC-1")).toEqual(["Claude is starting. Go to terminal"]);
    }
    // Another issue is given meanwhile.
    await user.click(row("ABC-2"));
    expect(box()).toBeVisible();
    await user.click(row("ABC-1"));
    expect(box()).toBeNull();
    await user.click(
      within(work()!).getByRole("button", { name: "Go to terminal" }),
    );
    expect(goToTerminal).toHaveBeenCalledExactlyOnceWith("t1");
    // The terminal was closed, and Rust has not answered yet.
    act(() => useWorkspaceStore.setState({ workspaces: [] }));
    expect(box()).toBeVisible();
  });

  it("is given again by who does not wait for the start any more", async () => {
    const { user } = await show();
    const stopWaiting = () =>
      within(work()!).getByRole("button", { name: "Stop waiting" });
    await user.click(row("ABC-1"));
    await user.type(note(), "Hello");
    // There is nothing yet that could go on without them.
    starts("ABC-1", null);
    expect(stopWaiting()).toBeDisabled();
    starts("ABC-1", "t1");
    expect(stopWaiting()).toHaveAccessibleDescription(/stays open/);
    await user.click(stopWaiting());
    expect(work()).toBeNull();
    expect(note()).toHaveValue("Hello");
    expect(note()).toHaveFocus();
    expect(jira().starting).toEqual({});

    // Also when another terminal has it, in which nothing runs any more.
    link("ABC-1");
    starts("ABC-1", "t2");
    await user.click(stopWaiting());
    expect(note()).toHaveValue("Hello");
    expect(note()).toHaveFocus();
    await user.click(within(box()!).getByRole("button", { name: "Cancel" }));
    expect(work()).toHaveTextContent("Refunds");
  });

  it("does not lose the keyboard when it cannot be given again", async () => {
    const { user } = await show();
    await user.click(row("ABC-1"));
    starts("ABC-1", "t1");
    api.issue.mockResolvedValue(jiraIssue("ABC-1", { status: DONE }));
    await act(() => jira().refresh(true));
    await user.click(
      within(work()!).getByRole("button", { name: "Stop waiting" }),
    );
    expect(work()).toBeNull();
    expect(box()).toBeNull();
    expect(screen.getByRole("group", { name: "ABC-1" })).toHaveFocus();
  });

  it("says after a while that Claude may be asking something", async () => {
    await show();
    await act(() => jira().select("ABC-1"));
    vi.useFakeTimers();
    try {
      starts("ABC-1", "t1");
      const hint = "Claude may be asking something in the terminal.";
      act(() => vi.advanceTimersByTime(HINT_AFTER_MS - 1));
      expect(work()).not.toHaveTextContent(hint);
      act(() => vi.advanceTimersByTime(1));
      expect(within(work()!).getByRole("status")).toHaveTextContent(hint);
      // Opened again, it says so at once.
      await act(() => jira().select(null));
      await act(() => jira().select("ABC-1"));
      act(() => vi.advanceTimersByTime(0));
      expect(work()).toHaveTextContent(hint);
    } finally {
      vi.useRealTimers();
    }
  });

  it("says in the box why it failed, with the text that was written", async () => {
    const { user } = await show();
    await user.click(row("ABC-1"));
    await user.type(note(), "Hello");
    starts("ABC-1", "t1");
    failsWith("ABC-1", "The terminal was not ready.", "t1");
    expect(note()).toHaveValue("Hello");
    expect(box()).toHaveTextContent(
      "Claude could not be started. The terminal was not ready.",
    );
    await user.click(
      within(box()!).getByRole("button", { name: "Go to terminal" }),
    );
    expect(goToTerminal).toHaveBeenCalledExactlyOnceWith("t1");
    // It shows nothing any more once it is closed.
    act(() => useWorkspaceStore.setState({ workspaces: [] }));
    expect(
      within(box()!).queryByRole("button", { name: "Go to terminal" }),
    ).toBeNull();
    expect(box()).toHaveTextContent("The terminal was not ready.");
  });

  it("has the reason read out, also in front of the user", async () => {
    const { user } = await show();
    await user.click(row("ABC-1"));
    const said = () =>
      within(detail()!)
        .getAllByRole("status")
        .filter((one) => one.textContent?.includes("not ready"));
    const places = within(detail()!).getAllByRole("status");
    starts("ABC-1", "t1");
    expect(said()).toEqual([]);
    failsWith("ABC-1", "The terminal was not ready.", "t1");
    // Once, in a place that was there before: only what comes in is read.
    expect(said()).toHaveLength(1);
    expect(places).toContain(said()[0]);
    expect(said()[0]).toHaveTextContent(
      "Claude could not be started. The terminal was not ready.",
    );
    // The same reason after another try is said again.
    starts("ABC-1", "t1");
    expect(said()).toEqual([]);
  });

  it("reads out no failure from before", async () => {
    let answer: (issue: JiraIssue) => void = () => undefined;
    api.issue.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    const { user } = await show();
    failsWith("ABC-1", "The terminal was not ready.", "t1");
    await user.click(row("ABC-1"));
    const said = () =>
      within(detail()!)
        .getAllByRole("status")
        .filter((one) => one.textContent?.includes("not ready"));
    // The box with the reason comes later than the place that is read out.
    await act(async () => answer(jiraIssue("ABC-1")));
    expect(box()).toHaveTextContent("The terminal was not ready.");
    expect(said()).toEqual([]);
    // The next one happens before the user, also for the same reason.
    starts("ABC-1", "t2");
    failsWith("ABC-1", "The terminal was not ready.", "t2");
    expect(said()).toHaveLength(1);
  });

  it.each<[string, () => void, boolean]>([
    ["works", () => (runs("Claude Code"), reports("working")), false],
    ["runs and says nothing", () => runs("Claude Code"), false],
    ["asks", () => (runs("Claude Code"), reports("blocked")), false],
    ["is finished", () => (runs("Claude Code"), reports("finished")), false],
    ["is idle", () => (runs("Claude Code"), reports("finished", true)), false],
    ["is open and has failed", () => (runs("Claude Code"), reports("failed")), true],
    [
      "is open and has failed, as the user knows",
      () => (runs("Claude Code"), reports("failed", true)),
      true,
    ],
    [
      "has failed, and then the bell rang",
      () => (runs("Claude Code"), reports("failed", true), waits("notice")),
      true,
    ],
    [
      "works, while a part of it has failed",
      () => (runs("Claude Code"), reports("working"), waits("failed")),
      false,
    ],
    ["has left its shell alone", () => runs(null), true],
    [
      "was stopped",
      () => act(() => memory().remember("t1", { stopped: true })),
      true,
    ],
    [
      "has ended with its shell",
      () => {
        runs(null);
        act(() => useTerminalStore.getState().markExited("t1", 0));
      },
      true,
    ],
    [
      "has no shell, as that failed",
      () => {
        runs(null);
        const error = { code: "PTY", message: "no", recoverable: true };
        act(() => useTerminalStore.getState().markError("t1", error));
      },
      true,
    ],
    ["was not started since Terminus was", () => undefined, true],
  ])("can be given again or not, when Claude %s", async (_, prepare, isOver) => {
    const error = vi.spyOn(toast, "error");
    error.mockClear();
    const reason = "The terminal was not ready.";
    vi.mocked(launchIssue).mockImplementation(async () => {
      fail("ABC-1", reason, "t2");
      throw new Error(reason);
    });
    const { user } = await show();
    act(() => useUiStore.getState().openJira());
    link("ABC-1");
    prepare();
    await user.click(row("ABC-1"));
    const again = () => screen.queryByRole("button", { name: "Give again" });
    if (isOver) {
      // The button does what it says.
      await user.click(again()!);
      expect(box()).toBeVisible();
      expect(note()).toHaveFocus();
      expect(jira().giving).toBeNull();
      act(() => {
        jira().setDraft("ABC-1", {
          mode: "implement",
          note: "",
          edited: null,
          projectId: "shop",
        });
      });
      await user.click(start());
      expect(launchIssue).toHaveBeenCalledOnce();
      // The box is there to say it, so nothing else does.
      expect(box()).toHaveTextContent(reason);
      expect(error).not.toHaveBeenCalled();
      await user.click(screen.getByRole("button", { name: "Cancel" }));
      expect(again()).toBeVisible();
    } else {
      expect(again()).toBeNull();
      failsWith("ABC-1", reason, "t2");
      expect(again()).toBeNull();
    }
    expect(work()).toBeVisible();
    expect(box()).toBeNull();
    error.mockRestore();
    act(() => useUiStore.getState().closeJira());
  });

  it("leads from what Claude has done to the status, which it does not change", async () => {
    const { user } = await show();
    link("ABC-1");
    runs("Claude Code");
    reports("finished");
    await user.click(row("ABC-1"));
    const button = () => screen.getByRole("button", { name: "Change status" });
    const menu = () => screen.queryByRole("dialog", { name: "Change status" });
    act(() => button().focus());
    await user.keyboard("{Enter}");
    expect(within(menu()!).getByRole("button", { name: "Done" })).toBeVisible();
    await user.keyboard("{Escape}");
    expect(menu()).toBeNull();
    expect(button()).toHaveFocus();

    api.check.mockRejectedValueOnce(jiraError("JIRA_AUTH"));
    await act(() => jira().refresh(true));
    expect(button()).toHaveAccessibleDescription(/connect to Jira again first/);
    await user.click(button());
    expect(menu()).toBeNull();
    expect(api.move).not.toHaveBeenCalled();
  });

  it("forgets the failure once Claude has worked in the terminal", async () => {
    const { user } = await show();
    link("ABC-1");
    runs(null);
    failsWith("ABC-1", "The terminal was not ready.", "t2");
    await user.click(row("ABC-1"));
    await user.type(note(), "Hello");
    expect(box()).toHaveTextContent("not ready");
    runs("Claude Code");
    expect(work()).toBeVisible();
    // It has ended there, and that is what the user wants to see.
    runs(null);
    expect(box()).toBeNull();
    expect(work()).toBeVisible();
    expect(jira().failed).toEqual({});
    await user.click(screen.getByRole("button", { name: "Give again" }));
    expect(box()).not.toHaveTextContent("not ready");
    expect(note()).toHaveValue("Hello");
  });

  it("shows the terminal as soon as Claude runs there after all", async () => {
    const error = vi.spyOn(toast, "error");
    let reject = (_reason: Error) => undefined as void;
    vi.mocked(launchIssue).mockImplementation(
      () => new Promise((_resolve, no) => (reject = no)),
    );
    const { user } = await show();
    act(() => useUiStore.getState().openJira());
    link("ABC-1");
    runs(null);
    await user.click(row("ABC-1"));
    const again = () => screen.getByRole("button", { name: "Give again" });
    const press = () => user.keyboard("{Meta>}{Enter}{/Meta}");

    // Asked for, but the user went on in the old terminal before.
    await user.click(again());
    await user.type(note(), "Hello");
    runs("Claude Code");
    expect(box()).toBeNull();
    expect(work()).toBeVisible();
    // What had the keyboard is gone.
    expect(detail()).toContainElement(document.activeElement as HTMLElement);
    await press();
    expect(launchIssue).not.toHaveBeenCalled();

    // It has ended there: the terminal stays, and what was written is kept.
    runs(null);
    expect(box()).toBeNull();
    await user.click(again());
    expect(note()).toHaveValue("Hello");
    act(() => {
      jira().setDraft("ABC-1", {
        ...jira().drafts["ABC-1"]!,
        projectId: "shop",
      });
    });
    await user.click(note());
    await press();
    expect(launchIssue).toHaveBeenCalledOnce();
    failsWith("ABC-1", "The terminal was not ready.", "t2");
    expect(box()).toHaveTextContent("The terminal was not ready.");

    const asks = {
      state: "blocked",
      message: "Which bank?",
      since: Date.now(),
    } as const;
    act(() => useAttentionStore.setState({ programs: { t1: asks } }));
    runs("Claude Code");
    expect(box()).toBeNull();
    expect(work()).toHaveTextContent("Which bank?");
    expect(within(work()!).getByRole("button", { name: "Answer" })).toBeVisible();
    await press();
    expect(launchIssue).toHaveBeenCalledOnce();
    // Nothing on the screen says it, so it is said elsewhere.
    expect(detail()).not.toHaveTextContent("not ready");
    await act(async () => reject(new Error("The terminal was not ready.")));
    expect(error).toHaveBeenCalledOnce();
    expect(jira().drafts["ABC-1"]?.note).toBe("Hello");
    error.mockRestore();
    act(() => useUiStore.getState().closeJira());
  });

  it("says it elsewhere only when the box is not there to say it", async () => {
    const error = vi.spyOn(toast, "error");
    let reject = (_reason: Error) => undefined as void;
    vi.mocked(launchIssue).mockImplementation(
      () => new Promise((_resolve, no) => (reject = no)),
    );
    const { user } = await show();
    act(() => useUiStore.getState().openJira());
    const give = async () => {
      act(() => {
        jira().setDraft("ABC-1", {
          mode: "implement",
          note: "",
          edited: null,
          projectId: "shop",
        });
      });
      await user.click(row("ABC-1"));
      await user.click(start());
      starts("ABC-1", "t1");
    };
    const notReady = async () => {
      failsWith("ABC-1", "The terminal was not ready.", "t1");
      await act(async () => reject(new Error("The terminal was not ready.")));
    };

    await give();
    await notReady();
    expect(box()).toHaveTextContent("The terminal was not ready.");
    expect(error).not.toHaveBeenCalled();

    const leave = [
      () => user.click(row("ABC-2")),
      async () => act(() => useUiStore.getState().closeJira()),
    ];
    for (const go of leave) {
      await give();
      await go();
      await notReady();
      expect(error).toHaveBeenCalledExactlyOnceWith(
        // Several can start at the same time.
        "Claude could not be started for ABC-1",
        expect.objectContaining({ description: "The terminal was not ready." }),
      );
      error.mockClear();
    }
    error.mockRestore();
  });

  it("is given again only when the user says so in the box", async () => {
    const { user } = await show();
    link("ABC-1");
    await user.click(row("ABC-1"));
    await user.click(screen.getByRole("button", { name: "Give again" }));
    expect(launchIssue).not.toHaveBeenCalled();
    expect(work()).toBeNull();
    expect(note()).toHaveFocus();
    expect(box()).toHaveTextContent("The one before stays open.");

    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(box()).toBeNull();
    expect(work()).toBeVisible();
    expect(detail()).toContainElement(document.activeElement as HTMLElement);

    await user.click(screen.getByRole("button", { name: "Give again" }));
    act(() => {
      jira().setDraft("ABC-1", {
        mode: "implement",
        note: "",
        edited: null,
        projectId: "shop",
      });
    });
    await user.keyboard("{Meta>}{Enter}{/Meta}");
    expect(launchIssue).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ key: "ABC-1" }),
      "shop",
      expect.any(String),
      "t1",
    );
    // It failed: the box stays, and the old terminal has the issue.
    failsWith("ABC-1", "The terminal was not ready.", "t2");
    expect(box()).toHaveTextContent("The terminal was not ready.");
    expect(inPlace("ABC-1")).toEqual([LINKED]);
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(work()).toBeVisible();
    expect(jira().failed).toEqual({});
    // It worked: the new one is shown.
    await user.click(screen.getByRole("button", { name: "Give again" }));
    act(
      () =>
        void memory().linkIssue(
          "t2",
          { site: SITE, key: "ABC-1", title: "x" },
          "t1",
        ),
    );
    expect(box()).toBeNull();
    expect(work()).toBeVisible();
  });

  it("is not given again when it is done or somebody else's", async () => {
    const rows = [
      jiraRow("ABC-1", { status: DONE }),
      jiraRow("ABC-2", { mine: false }),
    ];
    api.list.mockResolvedValue(page({ rows }));
    const { user } = await show();
    link("ABC-1");
    link("ABC-2", "t2");
    for (const key of ["ABC-1", "ABC-2"]) {
      await user.click(row(key));
      expect(work()).toBeVisible();
      expect(screen.queryByRole("button", { name: "Give again" })).toBeNull();
    }
  });

  it("can be given as before once it is unlinked", async () => {
    const { user } = await show();
    link("ABC-1");
    await user.click(row("ABC-1"));
    await user.click(screen.getByRole("button", { name: "Unlink" }));
    expect(work()).toBeNull();
    expect(box()).toBeVisible();
    expect(memory().entries.t1?.jira).toBeUndefined();
    expect(detail()).toContainElement(document.activeElement as HTMLElement);
  });

  it("names the key for the box of the issue that something else opens", async () => {
    const give = "⌘↵ give to Claude";
    const { user, retarget } = await show();
    await user.click(row("ABC-1"));
    expect(row("ABC-1")).toHaveFocus();
    expect(hints()).toContain(give);
    // As the button of a terminal does it, without a click in here.
    await retarget({ site: SITE, key: "ABC-2" });
    expect(row("ABC-1")).toHaveFocus();
    expect(box()).toBeVisible();
    expect(hints()).not.toContain(give);
    await retarget({ site: SITE, key: "ABC-1" });
    expect(hints()).toContain(give);
  });
});
