import { afterEach, describe, expect, it, vi } from "vitest";
import { formatDroppedPaths } from "./droppedPaths";
import { insertDroppedPaths } from "./FileDropHost";
import { getDefaultTerminalRuntimeRegistryIfInitialized } from "./runtime";

vi.mock("./runtime", () => ({
  getDefaultTerminalRuntimeRegistryIfInitialized: vi.fn(),
}));

describe("dropped files", () => {
  afterEach(() => {
    Reflect.deleteProperty(document, "elementFromPoint");
    document.body.innerHTML = "";
  });

  it("escapes what a POSIX shell would interpret", () => {
    expect(formatDroppedPaths(["/a/b c.txt", "/ğ/$(rm x);'q'"], "macos")).toBe(
      "/a/b\\ c.txt /ğ/\\$\\(rm\\ x\\)\\;\\'q\\' ",
    );
  });

  it("quotes Windows paths that need it", () => {
    expect(formatDroppedPaths(["C:\\a\\b.txt", "C:\\a b\\c"], "windows")).toBe(
      'C:\\a\\b.txt "C:\\a b\\c" ',
    );
  });

  it("skips names that could press Enter", () => {
    expect(formatDroppedPaths(["/a\nrm -rf x", "/b\u001b[201~"], "linux")).toBe("");
  });

  it("pastes into the terminal under the pointer", () => {
    document.body.innerHTML = '<div data-terminus-host="t2"><i></i></div>';
    const target = document.querySelector("i");
    document.elementFromPoint = vi.fn(() => target);
    const runtime = { paste: vi.fn(), focus: vi.fn() };
    const get = vi.fn(() => runtime);
    vi.mocked(getDefaultTerminalRuntimeRegistryIfInitialized).mockReturnValue({
      get,
    } as never);

    insertDroppedPaths(["/a.txt"], { x: 10, y: 20 });

    expect(get).toHaveBeenCalledWith("t2");
    expect(runtime.paste).toHaveBeenCalledWith("/a.txt ");
    expect(runtime.focus).toHaveBeenCalled();
  });
});
