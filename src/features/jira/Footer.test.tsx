import { render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import * as detection from "@/platform/detection";
import { Footer, type Place } from "./Footer";
import { resetJiraStoreForTests, useJiraStore } from "./jiraStore";

afterEach(() => {
  resetJiraStoreForTests();
  vi.restoreAllMocks();
});

it.each<[detection.DesktopPlatform, Place, string]>([
  ["macos", "note", "⌘↵ give to Claude Esc close the issue"],
  ["linux", "note", "Ctrl+↵ give to Claude Esc close the issue"],
  ["windows", "note", "Ctrl+↵ copy the text Esc close the issue"],
  ["macos", "text", "⌘↵ give to Claude Esc back to the short form"],
  ["macos", "beside", "⌘↵ give to Claude / search Esc close the issue"],
  ["macos", "issues", "↑↓ move ↵ open ⌘↵ give to Claude / search Esc close"],
])("names the key of the box on %s, at the place %s", (platform, place, all) => {
  vi.spyOn(detection, "detectDesktopPlatform").mockReturnValue(platform);
  const footer = (givesFromHere: boolean) => (
    <Footer
      place={place}
      covers={false}
      givesFromHere={givesFromHere}
      hasIssues
      canDrag={false}
      isCarrying={false}
    />
  );
  const { rerender } = render(footer(true));
  const hints = screen.getByTestId("jira-hints");
  expect(hints).toHaveTextContent(all);
  rerender(footer(false));
  expect(hints).not.toHaveTextContent("↵ give");
  expect(hints).not.toHaveTextContent("copy the text");
});

it("says what Escape does at a question, but not in the open text", () => {
  useJiraStore.setState({
    asked: {
      key: "ABC-1",
      from: "Open",
      to: { name: "Done", category: "done" },
    },
  });
  const footer = (place: Place) => (
    <Footer
      place={place}
      covers={false}
      givesFromHere={false}
      hasIssues
      canDrag
      isCarrying={false}
    />
  );
  const { rerender } = render(footer("beside"));
  const hints = screen.getByTestId("jira-hints");
  expect(hints).toHaveTextContent(/Esc cancel$/);
  // There, Escape closes the text first.
  rerender(footer("text"));
  expect(hints).toHaveTextContent("Esc back to the short form");
});
