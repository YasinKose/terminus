import { act, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { toast } from "sonner";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/components/ui/tooltip";
import i18n from "@/i18n";
import type { JiraRow, JiraStatus } from "@/lib/tauri/jira";
import {
  fakeJiraApi,
  jiraContext,
  jiraError,
  jiraPage,
  jiraRow,
  STATUSES,
} from "@/test/jiraApi";
import { stubWorkspaceWidth } from "@/test/workspaceWidth";
import { JiraView } from "./JiraView";
import {
  resetJiraStoreForTests,
  setJiraApi,
  useJiraStore,
} from "./jiraStore";

const [OPEN, REVIEW, DONE] = STATUSES;
const DOING: JiraStatus = { name: "Doing", category: "indeterminate" };
const ALL = [OPEN, DOING, REVIEW, DONE];

const ROWS = [
  jiraRow("ABC-1", { status: OPEN, title: "First" }),
  jiraRow("ABC-2", { status: OPEN, title: "Second" }),
  jiraRow("ABC-3", { status: DOING, title: "Third" }),
];

let api: ReturnType<typeof fakeJiraApi>;
const jira = () => useJiraStore.getState();
const onClose = vi.fn();
const finds = (rows: JiraRow[]) =>
  api.list.mockImplementation(async () => ({ ...jiraPage(), rows }));

const board = () => document.querySelector<HTMLElement>("[data-jira-board]")!;
const columns = () => [
  ...document.querySelectorAll<HTMLElement>("[data-column]"),
];
/** The name of a column, or where a card is. */
const nameOf = (column: Element | null) =>
  column?.querySelector("h3 bdi")?.textContent ?? null;
const column = (name: string) =>
  columns().find((one) => nameOf(one) === name)!;
const isStrip = (name: string) => column(name).querySelector("ul") === null;
const card = (key: string) =>
  board().querySelector<HTMLElement>(`[data-issue='${key}']`)!;
const place = (key: string) => card(key).closest("li")!;
const columnOf = (key: string) => nameOf(card(key).closest("[data-column]"));
const isFaded = (element: Element) => element.matches("[data-faded]");
const question = () => {
  const frame = document.querySelector<HTMLElement>("[data-jira-question]");
  if (frame) expect(frame).toHaveAttribute("role", "group");
  return frame;
};
const answer = (name: string | RegExp) =>
  within(question()!).getByRole("button", { name });
const ghost = () => document.querySelector("[data-carried]");
const detail = () => screen.queryByRole("complementary");
const settle = () => act(async () => undefined);
/** The click that belongs to letting go has come and gone. */
const afterClick = () =>
  act(() => new Promise<void>((done) => setTimeout(done)));

/** How far the columns have moved below the pointer. */
let shift = 0;
/** Next to each other from left to right, each 200 wide, with 10 between. */
const LEFT = (index: number) => 10 + index * 210 - shift;
const box = (x: number, y: number, width: number, height: number) =>
  ({
    x, y, width, height, left: x, top: y, right: x + width, bottom: y + height,
  }) as DOMRect;
const NOWHERE = box(0, 0, 0, 0);
function stubLayout() {
  const rectOf = (element: Element): DOMRect => {
    if (element.matches("[data-jira-board]")) return box(0, 100, 1070, 600);
    const own = element.closest<HTMLElement>("[data-column]");
    if (!own) return NOWHERE;
    const left = LEFT(columns().indexOf(own));
    if (element === own) return box(left, 110, 200, 580);
    if (element.matches("ul")) return box(left, 150, 200, 540);
    const cards = [...own.querySelectorAll("li")];
    const index = cards.indexOf(element as HTMLLIElement);
    return index < 0 ? NOWHERE : box(left + 8, 160 + index * 80, 184, 70);
  };
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(
    function (this: Element) {
      return rectOf(this);
    },
  );
}

type At = { x: number; y: number };
const over = (name: string, y = 400): At => ({
  x: LEFT(columns().indexOf(column(name))) + 100,
  y,
});
const pointer = ({ x, y }: At, more = {}) => ({
  pointerId: 1,
  pointerType: "mouse",
  button: 0,
  buttons: 1,
  clientX: x,
  clientY: y,
  ...more,
});
const middleOf = (element: Element): At => {
  const { x, y, width, height } = element.getBoundingClientRect();
  return { x: x + width / 2, y: y + height / 2 };
};
const press = (key: string, more = {}) =>
  fireEvent.pointerDown(card(key), pointer(middleOf(place(key)), more));
/** Also when the page draws no more under it. */
const moveTo = (at: At, more = {}) =>
  fireEvent.pointerMove(document.body, pointer(at, { button: -1, ...more }));
const letGo = (at: At) =>
  fireEvent.pointerUp(document.body, pointer(at, { buttons: 0 }));
/** It is over that column with the card, and the button is still down. */
function carry(key: string, to: string) {
  press(key);
  const { x, y } = middleOf(place(key));
  moveTo({ x: x + 6, y });
  moveTo(over(to));
}
function drop(key: string, to: string) {
  carry(key, to);
  letGo(over(to));
}
/** Time for some pictures of the page. */
const frames = () =>
  act(() => new Promise<void>((done) => setTimeout(done, 80)));
const keyDown = (key: string, more = {}) =>
  fireEvent.keyDown(document.activeElement ?? document.body, {
    key,
    code: key,
    ...more,
  });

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

async function show({ list = false } = {}) {
  const user = userEvent.setup({ pointerEventsCheck: 0 });
  const view = render(
    <TooltipProvider>
      <JiraView onClose={onClose} />
    </TooltipProvider>,
  );
  await settle();
  if (!list) {
    act(() => jira().setBoard(true));
    await settle();
  }
  return { user, ...view };
}

beforeEach(() => {
  resetJiraStoreForTests();
  api = fakeJiraApi();
  api.statuses.mockResolvedValue(ALL);
  setJiraApi(api);
  finds(ROWS);
  shift = 0;
  onClose.mockReset();
  stubWorkspaceWidth(1200);
  stubLayout();
  for (const kind of ["success", "info", "warning", "error"] as const) {
    vi.spyOn(toast, kind);
  }
});
afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  await i18n.changeLanguage("en");
});

describe("the columns", () => {
  it("shows a strip for a status without issues", async () => {
    const { user } = await show();
    expect(columns().map(nameOf)).toEqual(["Open", "Doing", "In Review", "Done"]);
    expect(["Open", "Doing"].some(isStrip)).toBe(false);
    expect(["In Review", "Done"].every(isStrip)).toBe(true);
    const strip = screen.getByRole("heading", { name: "In Review 0 issues" });
    expect(strip).toHaveAttribute("title", "In Review: 0 issues");
    expect(screen.getByRole("heading", { name: "Open 2" })).toBeVisible();

    // Neither Tab nor the arrows stop there.
    for (const one of board().querySelectorAll("[data-column] *")) {
      if (one.closest("[data-column]")!.querySelector("ul")) continue;
      expect(one).not.toHaveAttribute("tabindex");
    }
    // By itself, Chromium would stop at a column that can be scrolled.
    expect(column("Open").querySelector("ul")).toHaveAttribute("tabindex", "-1");
    act(() => card("ABC-3").focus());
    await user.keyboard("{ArrowRight}");
    expect(card("ABC-3")).toHaveFocus();
  });

  it("shows a strip also where the search finds nothing", async () => {
    await show();
    act(() => jira().setQuery("third"));
    expect(isStrip("Open")).toBe(true);
    expect(isStrip("Doing")).toBe(false);
    expect(columns()).toHaveLength(4);
    act(() => jira().setQuery("nothing"));
    expect(board()).toBeNull();
    expect(screen.getByText(/No issue matches/)).toBeVisible();
  });

  it("orders them in the language of the app", async () => {
    const names = ["Test", "İnceleme", "Çözüm"];
    api.statuses.mockResolvedValue(
      names.map((name) => ({ name, category: "indeterminate" })),
    );
    finds([jiraRow("ABC-1", { status: OPEN })]);
    await act(() => i18n.changeLanguage("tr"));
    await show();
    expect(columns().map(nameOf)).toEqual(["Open", "Çözüm", "İnceleme", "Test"]);
    expect(column("Test")).toHaveTextContent("0 iş");
  });

  it("reads no statuses while the list is shown", async () => {
    await show({ list: true });
    expect(api.statuses).not.toHaveBeenCalled();
    act(() => jira().setBoard(true));
    // Those with issues are there at once.
    expect(columns().map(nameOf)).toEqual(["Open", "Doing"]);
    await settle();
    expect(api.statuses).toHaveBeenCalledTimes(1);
    expect(columns()).toHaveLength(4);
  });

  it("says that the empty ones could not be read, and reads them again", async () => {
    api.statuses.mockRejectedValueOnce(jiraError("JIRA_NETWORK"));
    const { user } = await show();
    expect(columns().map(nameOf)).toEqual(["Open", "Doing"]);
    const line = screen.getByText(/^The empty columns could not be read\./);
    expect(line).toHaveRole("status");
    expect(screen.queryByRole("alert")).toBeNull();
    await user.click(screen.getByRole("button", { name: "Retry" }));
    expect(columns()).toHaveLength(4);
    expect(screen.queryByText(/could not be read/)).toBeNull();
  });

  it("offers to read again only what is read then", async () => {
    const others = ["B", "C", "D", "E", "F"].map((project) =>
      jiraRow(`${project}-1`, { status: OPEN }),
    );
    finds([...ROWS, ...others]);
    api.statuses.mockImplementation(async (_context, key) => {
      if (key.startsWith("ABC")) throw jiraError("JIRA_NETWORK");
      return ALL;
    });
    await show();
    expect(screen.getByText(/could not be read/)).toBeVisible();
    // Now it is the sixth, and of so many it is not read.
    finds([...others, ...ROWS]);
    await act(() => jira().refresh(true));
    await settle();
    expect(screen.queryByText(/could not be read/)).toBeNull();
  });

  it("says that there are none without a reason", async () => {
    api.statuses.mockResolvedValue([]);
    await show();
    expect(screen.getByText(/could not be read/)).toHaveTextContent(
      /^The empty columns could not be read\.$/,
    );
  });

  it("does not move them while a card is carried or a question is open", async () => {
    let come!: (statuses: JiraStatus[]) => void;
    finds([...ROWS, jiraRow("XYZ-1", { status: OPEN })]);
    api.statuses
      .mockResolvedValueOnce(ALL)
      .mockImplementationOnce(() => new Promise((done) => (come = done)));
    await show();
    const before = columns().map(nameOf);
    carry("ABC-1", "In Review");
    await act(async () => come([{ name: "Asking", category: "new" }]));
    expect(columns().map(nameOf)).toEqual(before);
    letGo(over("In Review"));
    expect(question()).not.toBeNull();
    expect(columns().map(nameOf)).toEqual(before);
    await afterClick();
    act(() => answer("Cancel").click());
    expect(columns().map(nameOf)).toEqual(["Asking", ...before]);
  });
});

describe("a card", () => {
  it("has its signs above the title", async () => {
    await show();
    const signs = [...card("ABC-1").querySelectorAll("svg[aria-label]")];
    expect(signs.map((one) => one.getAttribute("aria-label"))).toEqual([
      "Task",
      "Medium",
    ]);
    expect(card("ABC-1")).toHaveAccessibleName("Task ABC-1 Medium Ada Example First");
  });

  it("a click still opens the issue", async () => {
    await show();
    press("ABC-1");
    const { x, y } = middleOf(place("ABC-1"));
    moveTo({ x: x + 3, y: y + 3 });
    expect(ghost()).toBeNull();
    fireEvent.pointerUp(card("ABC-1"), pointer({ x: x + 3, y: y + 3 }));
    fireEvent.click(card("ABC-1"));
    await settle();
    expect(jira().selected).toBe("ABC-1");
    expect(question()).toBeNull();
  });

  it("follows the pointer, and its place stays", async () => {
    await show();
    press("ABC-1");
    const { x, y } = middleOf(place("ABC-1"));
    moveTo({ x: x + 5, y });
    expect(ghost()).toHaveTextContent("First");
    expect(ghost()).toHaveAttribute("aria-hidden", "true");
    // It is no second issue for who looks for one.
    expect(ghost()!.querySelector("[data-issue]")).toBeNull();
    expect(columnOf("ABC-1")).toBe("Open");
    expect(isFaded(place("ABC-1"))).toBe(true);
    expect(isFaded(place("ABC-2"))).toBe(false);
    moveTo(over("In Review"));
    expect((ghost() as HTMLElement).style.translate).toBe(
      `${over("In Review").x - x + LEFT(0) + 8}px ${400 - y + 160}px`,
    );
    expect(column("In Review")).toHaveAttribute("data-over");
    moveTo(over("Open"));
    // It is there already.
    expect(document.querySelector("[data-over]")).toBeNull();
    letGo(over("Open"));
    expect(ghost()).toBeNull();
    expect(question()).toBeNull();
    expect(isFaded(place("ABC-1"))).toBe(false);
  });

  it("is carried only with the first button, and not by a button in it", async () => {
    await show();
    const starts = () => {
      moveTo(over("In Review"));
      const isCarried = ghost() !== null;
      letGo(over("Open"));
      return isCarried;
    };
    for (const more of [
      { button: 2, buttons: 2 },
      { button: 1, buttons: 4 },
      // The menu of the right button, on a Mac.
      { ctrlKey: true },
      { pointerType: "touch" },
    ]) {
      press("ABC-1", more);
      expect(starts()).toBe(false);
    }
    const give = within(place("ABC-1")).getByRole("button", {
      name: "Give to Claude",
    });
    fireEvent.pointerDown(give, pointer(middleOf(place("ABC-1"))));
    expect(starts()).toBe(false);
    press("ABC-1");
    expect(starts()).toBe(true);
  });

  it("takes no status of another project", async () => {
    const OTHER: JiraStatus = { name: "Other", category: "new" };
    finds([...ROWS, jiraRow("XYZ-1", { status: OTHER })]);
    api.statuses.mockImplementation(async (_context, key) =>
      key.startsWith("XYZ") ? [OTHER, DONE] : ALL,
    );
    await show();
    carry("ABC-1", "Other");
    expect(isFaded(column("Other"))).toBe(true);
    expect(isFaded(column("In Review"))).toBe(false);
    expect(column("Other")).not.toHaveAttribute("data-over");
    letGo(over("Other"));
    expect(question()).toBeNull();
    expect(jira().asked).toBeNull();

    carry("XYZ-1", "Done");
    expect(["Open", "Doing", "In Review"].every((n) => isFaded(column(n)))).toBe(
      true,
    );
    letGo(over("Done"));
    expect(question()).toHaveAccessibleName(/^XYZ-1/);
  });

  it("goes to the column that is lit, also when that moves", async () => {
    await show();
    const lit = () => nameOf(document.querySelector("[data-over]"));
    carry("ABC-1", "Doing");
    expect(lit()).toBe("Doing");
    const at = over("Doing");
    // The strips get wider, or the wheel turns, and the pointer stands still.
    shift = 210;
    await frames();
    expect(lit()).toBe("In Review");
    // Nobody has seen this yet.
    shift = 420;
    letGo(at);
    expect(jira().asked?.to).toEqual(REVIEW);
  });

  it("lights the column in the same picture in which it changes", async () => {
    await show();
    carry("ABC-1", "Doing");
    shift = 210;
    // Letting go right after that is told before React draws by itself.
    const seen = await act(
      () =>
        new Promise<string | null>((done) => {
          const look = () =>
            done(nameOf(document.querySelector("[data-over]")));
          requestAnimationFrame(() => requestAnimationFrame(look));
        }),
    );
    expect(seen).toBe("In Review");
  });

  it("goes back when it is let go beside the columns", async () => {
    await show();
    carry("ABC-1", "In Review");
    letGo({ x: LEFT(2) + 205, y: 400 });
    expect(jira().asked).toBeNull();
    carry("ABC-1", "In Review");
    // Over what lies above the board.
    letGo({ ...over("In Review"), y: 50 });
    expect(jira().asked).toBeNull();
    expect(ghost()).toBeNull();
  });
});

describe("carrying ends without anything", () => {
  const isOver = () => {
    expect(ghost()).toBeNull();
    expect(document.documentElement).not.toHaveAttribute("data-card-drag");
    letGo(over("In Review"));
    expect(jira().asked).toBeNull();
  };

  it("Escape ends only the carrying", async () => {
    await show();
    await act(() => jira().select("ABC-2"));
    carry("ABC-1", "In Review");
    keyDown("Escape");
    // Held down, it goes on to nothing else.
    keyDown("Escape", { repeat: true });
    expect(ghost()).toBeNull();
    expect(detail()).not.toBeNull();
    expect(onClose).not.toHaveBeenCalled();
    // Letting go over the card is no click on it.
    fireEvent.pointerUp(card("ABC-1"), pointer(over("Open"), { buttons: 0 }));
    fireEvent.click(card("ABC-1"));
    expect(jira().selected).toBe("ABC-2");
    isOver();

    await afterClick();
    fireEvent.keyUp(document.body, { key: "Escape", code: "Escape" });
    keyDown("Escape");
    expect(detail()).toBeNull();
  });

  it.each([
    ["the system takes the pointer", () => fireEvent.pointerCancel(window, pointer({ x: 0, y: 0 }))],
    ["the window loses the focus", () => fireEvent.blur(window)],
    // It was let go where nobody has told it.
    ["the button is up", () => moveTo(over("Done"), { buttons: 0 })],
  ])("when %s", async (_why, happens) => {
    await show();
    carry("ABC-1", "In Review");
    act(() => void happens());
    isOver();
  });

  it("when a new list has no such card any more", async () => {
    await show();
    carry("ABC-1", "In Review");
    finds(ROWS.slice(1));
    await act(() => jira().refresh(true));
    isOver();
    // Another one does not end it.
    carry("ABC-2", "In Review");
    finds(ROWS.slice(1, 2));
    await act(() => jira().refresh(true));
    expect(ghost()).not.toBeNull();
  });

  it("when a new list has it in another column", async () => {
    await show();
    carry("ABC-1", "In Review");
    finds([jiraRow("ABC-1", { status: REVIEW, title: "First" }), ...ROWS.slice(1)]);
    await act(() => jira().refresh(true));
    expect(columnOf("ABC-1")).toBe("In Review");
    letGo(over("Open"));
    isOver();
  });

  it("when the connection is lost", async () => {
    await show();
    carry("ABC-1", "In Review");
    api.check.mockRejectedValueOnce(jiraError("JIRA_AUTH"));
    await act(() => jira().refresh(true));
    isOver();
  });

  it("when the view closes", async () => {
    const { unmount } = await show();
    carry("ABC-1", "In Review");
    unmount();
    isOver();
  });
});

describe("a card can not be carried", () => {
  const isFixed = (key: string) => {
    const { asked } = jira();
    expect(place(key)).not.toHaveClass("cursor-grab");
    carry(key, "Done");
    expect(ghost()).toBeNull();
    letGo(over("Done"));
    expect(jira().asked).toBe(asked);
  };

  it("while Jira is not connected", async () => {
    await show();
    expect(place("ABC-1")).toHaveClass("cursor-grab");
    api.check.mockRejectedValueOnce(jiraError("JIRA_AUTH"));
    await act(() => jira().refresh(true));
    isFixed("ABC-1");
  });

  it("while another change is on its way", async () => {
    const { user } = await show();
    const { resolve } = answersLater();
    drop("ABC-1", "In Review");
    await user.click(answer("Change"));
    isFixed("ABC-1");
    isFixed("ABC-2");
    await resolve(REVIEW);
    expect(place("ABC-2")).toHaveClass("cursor-grab");
  });

  it("while nobody knows whether its last change has worked", async () => {
    const { user } = await show();
    api.move.mockRejectedValueOnce(jiraError("JIRA_UNCONFIRMED"));
    drop("ABC-1", "In Review");
    await user.click(answer("Change"));
    isFixed("ABC-1");
    expect(place("ABC-2")).toHaveClass("cursor-grab");
  });

  it("before the statuses of its project are known", async () => {
    let come!: (statuses: JiraStatus[]) => void;
    api.statuses.mockImplementationOnce(
      () => new Promise((done) => (come = done)),
    );
    await show();
    expect(place("ABC-1")).not.toHaveClass("cursor-grab");
    carry("ABC-1", "Doing");
    expect(ghost()).toBeNull();
    letGo(over("Doing"));
    await act(async () => come(ALL));
    drop("ABC-1", "Doing");
    expect(question()).not.toBeNull();
  });
});

describe("a card that was dropped", () => {
  it("dropping sends nothing", async () => {
    await show();
    drop("ABC-1", "In Review");
    expect(columnOf("ABC-1")).toBe("In Review");
    expect(isStrip("In Review")).toBe(false);
    expect(question()).toHaveTextContent(
      "Change to In Review?It changes in Jira, and your team sees it too.",
    );
    expect(question()).toHaveAccessibleName("ABC-1: First");
    expect(answer("Cancel")).toHaveFocus();
    // Who does not see it hears with the button what it is about.
    for (const name of ["Change", "Cancel"]) {
      expect(answer(name)).toHaveAccessibleDescription(
        "Change to In Review? It changes in Jira, and your team sees it too.",
      );
    }
    // Nothing is opened by letting go of it.
    fireEvent.click(card("ABC-1"));
    await settle();
    expect(jira().selected).toBeNull();
    expect(api.move).not.toHaveBeenCalled();
  });

  it("only Değiştir sends, once", async () => {
    const { user } = await show();
    const { resolve } = answersLater();
    drop("ABC-1", "In Review");
    await afterClick();
    const button = answer("Change");
    fireEvent.click(button, { detail: 1 });
    fireEvent.click(button, { detail: 2 });
    fireEvent.keyDown(button, { key: "Enter", code: "Enter", repeat: true });
    expect(question()).toHaveTextContent("Changing…");
    expect(within(question()!).queryByRole("button")).toBeNull();
    expect(within(question()!).getByRole("status")).toHaveFocus();
    // Neither a key nor another drop does anything to it.
    await user.keyboard("{Escape}{Enter}");
    drop("ABC-2", "In Review");
    expect(columnOf("ABC-1")).toBe("In Review");
    expect(columnOf("ABC-2")).toBe("Open");
    expect(onClose).not.toHaveBeenCalled();
    expect(api.move).toHaveBeenCalledExactlyOnceWith(
      jiraContext(),
      "ABC-1",
      "In Review",
      expect.any(Number),
    );

    finds([jiraRow("ABC-1", { status: REVIEW, title: "First" }), ...ROWS.slice(1)]);
    await resolve(REVIEW);
    expect(question()).toBeNull();
    expect(columnOf("ABC-1")).toBe("In Review");
    expect(card("ABC-1")).toHaveFocus();
    expect(toast.success).toHaveBeenCalledExactlyOnceWith(
      "ABC-1 is now In Review",
    );
    expect(api.move).toHaveBeenCalledTimes(1);
  });

  it("is not confirmed by a key that is held down", async () => {
    const { user } = await show();
    drop("ABC-1", "In Review");
    act(() => answer("Change").focus());
    const isFree = keyDown("Enter", { repeat: true });
    expect(isFree).toBe(false);
    await user.keyboard("{/Enter}{Enter}");
    expect(api.move).toHaveBeenCalledTimes(1);
  });

  it("Vazgeç and Escape put it back", async () => {
    const { user } = await show();
    await act(() => jira().select("ABC-3"));
    for (const leave of [
      () => user.click(answer("Cancel")),
      () => user.keyboard("{Enter}"),
      () => user.keyboard("{Escape>}"),
      // From wherever the keyboard is in the view.
      async () => {
        await user.keyboard("{/Escape}");
        act(() => screen.getByRole("textbox", { name: /Search/ }).focus());
        await user.keyboard("{Escape}");
      },
    ]) {
      drop("ABC-1", "In Review");
      expect(columnOf("ABC-1")).toBe("In Review");
      await leave();
      expect(question()).toBeNull();
      expect(columnOf("ABC-1")).toBe("Open");
      expect(isStrip("In Review")).toBe(true);
    }
    expect(detail()).not.toBeNull();
    expect(onClose).not.toHaveBeenCalled();
    expect(api.move).not.toHaveBeenCalled();
    // The user has done it, so nobody has to tell them.
    for (const kind of ["success", "info", "warning", "error"] as const) {
      expect(toast[kind]).not.toHaveBeenCalled();
    }
  });

  it("gives the keyboard to the card in its place", async () => {
    const { user } = await show();
    drop("ABC-2", "Done");
    await user.keyboard("{Escape}");
    expect(card("ABC-2")).toHaveFocus();

    // In WebKit, a button that is clicked leaves it to what is around.
    drop("ABC-2", "Done");
    await afterClick();
    act(() => question()!.closest("ul")!.focus());
    fireEvent.click(answer("Cancel"));
    expect(card("ABC-2")).toHaveFocus();
  });

  it("shows where the issue is once that is known", async () => {
    await show();
    drop("ABC-1", "In Review");
    finds([jiraRow("ABC-1", { status: DONE, title: "First" }), ...ROWS.slice(1)]);
    await act(() => jira().refresh(true));
    expect(question()).toBeNull();
    expect(columnOf("ABC-1")).toBe("Done");
    expect(card("ABC-1")).toHaveFocus();
  });

  it("gives the keyboard to the view when no board is left", async () => {
    await show();
    act(() => jira().setQuery("first"));
    drop("ABC-1", "In Review");
    expect(answer("Cancel")).toHaveFocus();
    finds([jiraRow("ABC-1", { status: OPEN, title: "Renamed" })]);
    await act(() => jira().refresh(true));
    expect(board()).toBeNull();
    expect(jira().asked).toBeNull();
    expect(screen.getByRole("region", { name: "Jira" })).toHaveFocus();
  });

  it("is brought into sight with its question", async () => {
    const seen = vi.fn();
    Element.prototype.scrollIntoView = function (this: Element) {
      seen(this.querySelector("[data-jira-question]") !== null && this.tagName);
    };
    try {
      await show();
      drop("ABC-1", "In Review");
      expect(seen).toHaveBeenCalledWith("LI");
    } finally {
      Reflect.deleteProperty(Element.prototype, "scrollIntoView");
    }
  });

  it("takes no keyboard when the user comes back to its tab", async () => {
    const { user } = await show();
    answersLater();
    drop("ABC-1", "In Review");
    await user.click(answer("Change"));
    await act(() => jira().changeTab("team"));
    const search = screen.getByRole("textbox", { name: /Search/ });
    act(() => search.focus());
    await act(() => jira().changeTab("assigned"));
    expect(question()).toHaveTextContent("Changing…");
    expect(search).toHaveFocus();
  });

  it("goes back when an issue covers the board", async () => {
    stubWorkspaceWidth(500);
    await show();
    drop("ABC-1", "In Review");
    await act(() => jira().select("ABC-3"));
    expect(jira().asked).toBeNull();
  });

  it("goes back when another one is carried, which can be itself", async () => {
    await show();
    drop("ABC-1", "In Review");
    carry("ABC-2", "Done");
    expect(columnOf("ABC-1")).toBe("Open");
    letGo(over("Done"));
    expect(question()).toHaveAccessibleName(/^ABC-2/);

    carry("ABC-2", "In Review");
    expect(isFaded(place("ABC-2"))).toBe(true);
    expect(columnOf("ABC-2")).toBe("Open");
    letGo(over("In Review"));
    expect(jira().asked).toEqual({ key: "ABC-2", from: "Open", to: REVIEW });
    expect(api.move).not.toHaveBeenCalled();
  });

  it("a refusal puts it back", async () => {
    const { user } = await show();
    api.move.mockRejectedValueOnce({
      ...jiraError("JIRA_REFUSED"),
      details: { sentence: "A field is required.", status: OPEN },
    });
    drop("ABC-1", "In Review");
    await user.click(answer("Change"));
    expect(question()).toBeNull();
    expect(columnOf("ABC-1")).toBe("Open");
    expect(card("ABC-1")).toHaveFocus();
    expect(toast.error).toHaveBeenCalledExactlyOnceWith(
      "ABC-1 was not changed",
      expect.objectContaining({ description: "A field is required." }),
    );
  });

  it("goes back with the warning when nobody knows it", async () => {
    const { user } = await show();
    api.move.mockRejectedValueOnce(jiraError("JIRA_UNCONFIRMED"));
    drop("ABC-1", "In Review");
    await user.click(answer("Change"));
    expect(columnOf("ABC-1")).toBe("Open");
    expect(toast.warning).toHaveBeenCalledExactlyOnceWith(
      "ABC-1: it is not known whether Jira has changed the status",
      expect.anything(),
    );
  });

  it("does not promise to drag what can not be dragged", async () => {
    let come!: (statuses: JiraStatus[]) => void;
    api.statuses.mockImplementationOnce(
      () => new Promise((done) => (come = done)),
    );
    await show();
    const hints = screen.getByTestId("jira-hints");
    expect(hints).not.toHaveTextContent("Drag");
    await act(async () => come(ALL));
    expect(hints).toHaveTextContent("Drag change the status");
    // Of what the search finds, too.
    act(() => jira().setQuery("nothing"));
    expect(hints).not.toHaveTextContent("Drag");
    act(() => jira().setQuery(""));
    api.check.mockRejectedValueOnce(jiraError("JIRA_AUTH"));
    await act(() => jira().refresh(true));
    expect(hints).not.toHaveTextContent("Drag");
  });

  it("says what Escape does", async () => {
    await show();
    const hints = () => screen.getByTestId("jira-hints").textContent;
    expect(hints()).toMatch(/Esc close Drag change the status$/);
    carry("ABC-1", "In Review");
    expect(hints()).toBe("Esc cancel");
    letGo(over("In Review"));
    expect(hints()).toMatch(/Esc cancel$/);
    await afterClick();
    act(() => answer("Cancel").click());
    expect(hints()).toMatch(/Esc close/);
  });
});

describe("near the edge", () => {
  it("scrolls the board and the column under the pointer", async () => {
    await show();
    const list = column("Doing").querySelector("ul")!;
    carry("ABC-1", "Doing");
    await frames();
    expect([board().scrollLeft, list.scrollTop]).toEqual([0, 0]);
    moveTo({ ...over("Doing"), y: 685 });
    await frames();
    expect(list.scrollTop).toBeGreaterThan(0);
    expect(board().scrollLeft).toBe(0);

    moveTo({ x: 1065, y: 400 });
    await frames();
    expect(board().scrollLeft).toBeGreaterThan(0);
    letGo({ x: 1065, y: 400 });
    const { scrollLeft } = board();
    await frames();
    expect(board().scrollLeft).toBe(scrollLeft);
  });
});
