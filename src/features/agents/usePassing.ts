import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { goToTerminal } from "@/features/notifications/goToTerminal";
import i18n from "@/i18n";
import { reportError } from "@/lib/errors";
import type { Passed } from "./pass";

/** Why it did not work, or not for certain. */
export type Problem = Exclude<Passed, "done">;

/** Something is there, and only its terminal shows what. */
export const isInTerminal = (problem: Problem | null) =>
  problem === "half" || problem === "different";

export type Passing = {
  isPassing: boolean;
  problem: Problem | null;
  /**
   * Gives whether the agent has it and the user still looks. Does nothing while
   * another is on its way, or once the user has left.
   */
  pass: (
    to: { sessionId: string; title: string },
    send: () => Promise<Passed>,
  ) => Promise<boolean>;
  forget: () => void;
};

/**
 * One thing at a time that goes to an agent. What came of it is told also when
 * the user no longer looks: it is on its way and cannot be taken back.
 */
export function usePassing(isShown: () => boolean): Passing {
  const [isPassing, setPassing] = useState(false);
  const [problem, setProblem] = useState<Problem | null>(null);
  const isBusy = useRef(false);
  const isHere = useRef(false);
  useEffect(() => {
    isHere.current = true;
    return () => void (isHere.current = false);
  }, []);

  const pass = useCallback<Passing["pass"]>(
    async ({ sessionId, title }, send) => {
      // What the user saw still stands there while it fades out.
      if (isBusy.current || !isShown()) return false;
      isBusy.current = true;
      setPassing(true);
      setProblem(null);
      let passed: Passed;
      try {
        passed = await send();
      } catch (error) {
        reportError(i18n.t("errors.passToAgent"), error);
        // Some of it can be there.
        passed = "half";
      }
      isBusy.current = false;
      setPassing(false);
      if (passed === "done") {
        toast.success(i18n.t("agents.passed.done", { name: title }));
        return isHere.current;
      }
      setProblem(passed);
      if (!isHere.current || !isShown()) {
        const what = isInTerminal(passed) ? "agents.lookThere" : "agents.notPassed";
        toast.error(i18n.t(what, { name: title }), {
          description: i18n.t(`agents.passed.${passed}`),
          action: {
            label: i18n.t("terminalFinder.open"),
            onClick: () => goToTerminal(sessionId),
          },
        });
      }
      return false;
    },
    [isShown],
  );
  const forget = useCallback(() => setProblem(null), []);

  return { isPassing, problem, pass, forget };
}
