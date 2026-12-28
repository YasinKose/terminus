import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TerminalSearchBar } from "@/features/terminal/TerminalSearchBar";
import { WorkspaceContextMenu } from "@/features/workspaces/WorkspaceContextMenu";
import { keepWebViewMenuAway } from "./webViewMenu";

let end: (() => void) | null = null;
afterEach(() => {
  end?.();
  end = null;
  window.getSelection()?.removeAllRanges();
  vi.restoreAllMocks();
});

/** Whether the web view would show its own menu there, with "Reload" in it. */
const showsWebViewMenu = (element: Element, at = { clientX: 5, clientY: 5 }) =>
  fireEvent.contextMenu(element, at);

function select(element: Element, box: DOMRectInit): void {
  const range = document.createRange();
  range.selectNodeContents(element);
  range.getClientRects = () =>
    [DOMRect.fromRect(box)] as unknown as DOMRectList;
  window.getSelection()!.addRange(range);
}

describe("the menu of the web view", () => {
  it("comes only where text can be typed", () => {
    end = keepWebViewMenuAway();
    render(
      <main>
        <p>text</p>
        <button>button</button>
        <input aria-label="field" />
        <input aria-label="search" type="search" />
        <textarea aria-label="area" />
        <input aria-label="check" type="checkbox" />
        <input aria-label="choice" type="radio" />
        <input aria-label="range" type="range" />
        <div contentEditable suppressContentEditableWarning data-testid="code">
          <b>line</b>
          <i contentEditable={false}>folded</i>
        </div>
        <div contentEditable={false} suppressContentEditableWarning>
          locked
        </div>
      </main>,
    );
    const shown = [
      ...["field", "search", "area"].map((name) => screen.getByLabelText(name)),
      screen.getByTestId("code"),
      screen.getByText("line"),
    ];
    for (const element of shown) expect(showsWebViewMenu(element)).toBe(true);
    const others = [
      ...["check", "choice", "range"].map((name) => screen.getByLabelText(name)),
      ...["text", "button", "folded", "locked"].map((text) =>
        screen.getByText(text),
      ),
      document.body,
    ];
    for (const element of others) expect(showsWebViewMenu(element)).toBe(false);
  });

  it("comes on selected text, to copy it, and not beside it", () => {
    end = keepWebViewMenuAway();
    render(<p>text</p>);
    const text = screen.getByText("text");
    select(text, { x: 10, y: 10, width: 40, height: 12 });
    expect(showsWebViewMenu(text, { clientX: 20, clientY: 15 })).toBe(true);
    expect(showsWebViewMenu(text, { clientX: 60, clientY: 15 })).toBe(false);
    window.getSelection()!.removeAllRanges();
    expect(showsWebViewMenu(text, { clientX: 20, clientY: 15 })).toBe(false);
  });

  it("leaves our own menus as they are", async () => {
    end = keepWebViewMenuAway();
    render(
      <WorkspaceContextMenu
        canMoveLeft
        canMoveRight
        onRename={() => {}}
        onMove={() => {}}
        onStop={() => {}}
        onClose={() => {}}
      >
        <button>workspace</button>
      </WorkspaceContextMenu>,
    );
    const isShown = showsWebViewMenu(screen.getByText("workspace"));
    expect(isShown).toBe(false);
    expect(await screen.findByRole("menu")).toBeVisible();
  });

  it("does not come on the buttons of the search in a terminal", () => {
    end = keepWebViewMenuAway();
    const menuOfTerminal = vi.fn();
    render(
      <div onContextMenu={menuOfTerminal}>
        <TerminalSearchBar
          runtime={undefined}
          requestId={1}
          onClose={() => {}}
        />
      </div>,
    );
    const field = screen.getByRole("textbox");
    expect(showsWebViewMenu(field)).toBe(true);
    for (const button of screen.getAllByRole("button")) {
      expect(showsWebViewMenu(button)).toBe(false);
    }
    expect(menuOfTerminal).not.toHaveBeenCalled();
  });
});
