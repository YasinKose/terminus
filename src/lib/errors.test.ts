import { describe, expect, it } from "vitest";
import { errorCode, errorMessage } from "./errors";

describe("Tauri error normalization", () => {
  it("reads structured payloads without serializing details", () => {
    const error = {
      code: "SESSION_NOT_FOUND",
      message: "session missing",
      details: { env: "must-not-render" },
      recoverable: true,
    };
    expect(errorCode(error)).toBe("SESSION_NOT_FOUND");
    expect(errorMessage(error)).toBe("session missing");
    expect(errorMessage(error)).not.toContain("must-not-render");
  });

  it("says in the user's language that Linux does not answer", () => {
    const error = { code: "WSL_NO_ANSWER", message: "raw", recoverable: true };
    expect(errorMessage(error)).toBe(
      "The Linux in Windows (WSL) does not answer. Try again in a moment.",
    );
  });

  it("uses Error messages and a bounded generic fallback", () => {
    expect(errorMessage(new Error("backend failed"))).toBe("backend failed");
    expect(errorMessage({ unexpected: true })).toBe(
      "Unexpected application error",
    );
    expect(errorMessage(new Error("x".repeat(600)))).toHaveLength(240);
  });
});
