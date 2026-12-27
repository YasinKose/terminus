import { beforeEach, describe, expect, it, vi } from "vitest";
import { tauriEditorApi } from "./editor";

const invokeMock = vi.fn();

vi.mock("@tauri-apps/api/core", () => ({
  invoke: (...args: unknown[]) => invokeMock(...args),
}));

const place = { projectId: "proj-1", root: "/w" };

describe("tauriEditorApi", () => {
  beforeEach(() => {
    invokeMock.mockReset();
    invokeMock.mockResolvedValue(undefined);
  });

  it("names the project and the root with every command", async () => {
    await tauriEditorApi.list(place, "src");
    expect(invokeMock).toHaveBeenCalledWith("editor_list_folder", {
      input: { projectId: "proj-1", root: "/w", path: "src" },
    });

    await tauriEditorApi.read(place, "a.ts");
    expect(invokeMock).toHaveBeenCalledWith("editor_read_text", {
      input: { projectId: "proj-1", root: "/w", path: "a.ts" },
    });

    const files = [{ path: "a.ts", stamp: "s", version: "v" }];
    await tauriEditorApi.look(place, files);
    expect(invokeMock).toHaveBeenCalledWith("editor_look", {
      input: { projectId: "proj-1", root: "/w", files },
    });
  });

  it("writes only the new text of a file that was read", async () => {
    const read = {
      path: "other.ts",
      text: "a",
      version: "v",
      stamp: "s",
      lineEnding: "crLf" as const,
      hasBom: true,
      byteSize: 1,
      readOnly: null,
    };
    await tauriEditorApi.write(place, "a.ts", read);
    expect(invokeMock.mock.calls[0]).toStrictEqual([
      "editor_write_text",
      {
        input: {
          projectId: "proj-1",
          root: "/w",
          path: "a.ts",
          text: "a",
          lineEnding: "crLf",
          hasBom: true,
          version: "v",
        },
      },
    ]);
  });

  it("looks at open files without sending their text", async () => {
    const open = {
      path: "a.ts",
      text: "a",
      version: "v",
      stamp: "s",
      lineEnding: "lf" as const,
      hasBom: false,
      byteSize: 1,
      readOnly: null,
    };
    await tauriEditorApi.look(place, [open]);
    expect(invokeMock.mock.calls[0]).toStrictEqual([
      "editor_look",
      {
        input: {
          projectId: "proj-1",
          root: "/w",
          files: [{ path: "a.ts", stamp: "s", version: "v" }],
        },
      },
    ]);
  });
});
