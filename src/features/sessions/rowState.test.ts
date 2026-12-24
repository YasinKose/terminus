import { expect, it } from "vitest";
import { workState } from "./rowState";

const running = (activity: "active" | "quiet", unread = false) =>
  ({ status: "running", activity, unread }) as const;
const program = (state: "working" | "finished" | "failed" | "idle") => ({
  state,
  message: null,
  since: 0,
});

it("tells how the work goes rather than what the screen does", () => {
  expect(workState(running("active"), undefined, program("finished"))).toBe("idle");
  expect(workState(running("quiet", true), undefined, program("idle"))).toBe("idle");
  expect(workState(running("quiet"), undefined, program("failed"))).toBe("failed");
  expect(workState(running("quiet"), "finished", program("finished"))).toBe("finished");
  expect(workState(running("quiet"), undefined, program("working"))).toBe("working");
  expect(workState(running("active"), undefined, undefined)).toBe("active");
  expect(workState(undefined, undefined, undefined)).toBe("notStarted");
  expect(workState(undefined, undefined, undefined, true)).toBe("stopped");
  // Its shell runs again.
  expect(workState(running("quiet"), undefined, undefined, true)).toBe("quiet");
  const codex = { ...running("quiet"), foregroundProcessTitle: "Codex" };
  expect(workState(codex, undefined, undefined)).toBe("unknown");
  expect(workState(codex, undefined, program("idle"))).toBe("idle");
  expect(workState(running("quiet"), undefined, undefined)).toBe("quiet");
});
