import { afterEach, expect, it, vi } from "vitest";
import { logCaughtError } from "./caughtError";

const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
afterEach(() => log.mockClear());

const written = () => log.mock.calls.flat().join("\n");
const drawnIn = { componentStack: "\n    at IssuePane\n    at JiraArea" };

function withStack(error: Error, stack: string | undefined): Error {
  Object.defineProperty(error, "stack", { value: stack });
  return error;
}

it("says what kind of error it was and where, not what it says", () => {
  function drawIssue(): never {
    throw new TypeError("The password of ABC-1 is hunter2");
  }
  try {
    drawIssue();
  } catch (error) {
    logCaughtError(error, drawnIn);
  }
  expect(log).toHaveBeenCalledOnce();
  expect(written()).toContain("TypeError");
  expect(written()).toMatch(/drawIssue.*caughtError\.test\.ts:\d+:\d+/);
  expect(written()).toContain("at IssuePane");
  expect(written()).not.toMatch(/ABC-1|hunter2/);
});

it("leaves out a message that looks like a place in the code", () => {
  const message = "ABC-1\n    at secret (app://x/issue.js:1:2)\nhunter2";
  logCaughtError(
    withStack(
      new Error(message),
      `Error: ${message}\n    at draw (app://x/index.js:3:4)`,
    ),
    drawnIn,
  );
  expect(written()).toContain("at draw (app://x/index.js:3:4)");
  expect(written()).not.toMatch(/ABC-1|secret|hunter2/);
});

it.each([
  ["another one", "Changed"],
  ["none any more", ""],
])("leaves out a message that is %s by now", (_, message) => {
  const error = withStack(
    new Error(message),
    "Error: ABC-1\nsomeone@example.com wrote hunter2\n    at secret\n    at draw (app://x/index.js:3:4)",
  );
  logCaughtError(error, drawnIn);
  expect(written()).toContain("at IssuePane");
  expect(written()).not.toMatch(/ABC-1|someone|secret|hunter2/);
});

it("leaves out the rest of a message that was longer before", () => {
  const error = withStack(
    new Error("ABC-1"),
    "Error: ABC-1\nsomeone@example.com wrote hunter2\n    at draw (app://x/index.js:3:4)",
  );
  logCaughtError(error, drawnIn);
  expect(written()).toContain("at draw (app://x/index.js:3:4)");
  expect(written()).not.toMatch(/ABC-1|someone|hunter2/);
});

it("leaves out the rest of its line, also when that looks like a place", () => {
  const error = withStack(
    new Error("ABC-1"),
    "Error: ABC-1 at hunter2 (app://x/issue.js:1:2)\n    at draw (app://x/index.js:3:4)",
  );
  logCaughtError(error, drawnIn);
  expect(written()).toContain("at draw (app://x/index.js:3:4)");
  expect(written()).not.toMatch(/hunter2/);
});

it("keeps the places of an error that never had a message", () => {
  const stack = "Error\n    at draw (app://x/index.js:3:4)";
  logCaughtError(withStack(new Error(), stack), drawnIn);
  expect(written()).toContain("at draw (app://x/index.js:3:4)");
});

it("keeps every place of WebKit, which writes no message there", () => {
  // The same word as in the first of them.
  const error = withStack(
    new Error("draw"),
    "draw@tauri://localhost/index.js:3:4\n@tauri://localhost/index.js:5:6\nrender@[native code]",
  );
  logCaughtError(error, drawnIn);
  expect(written()).toContain("draw@tauri://localhost/index.js:3:4");
  expect(written()).toContain("@tauri://localhost/index.js:5:6");
});

it.each([
  ["a text", "hunter2"],
  ["an error without places", withStack(new Error("hunter2"), undefined)],
  ["one with only its message", withStack(new Error("hunter2"), "Error: hunter2")],
  ["nothing", undefined],
])("writes down no text of %s", (_, thrown) => {
  logCaughtError(thrown, {});
  expect(log).toHaveBeenCalledOnce();
  expect(written()).not.toContain("hunter2");
});
