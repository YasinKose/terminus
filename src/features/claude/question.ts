import type { TFunction } from "i18next";
import { useCallback, useEffect, useRef, useState } from "react";
import { errorMessage } from "@/lib/errors";
import type { ClaudeSearch } from "@/lib/tauri/claude";
import { getClaudeApi } from "./resume";

let lastNumber = 0;
/** Also higher than those from before the page was loaded again. */
export const nextNumber = () =>
  (lastNumber = Math.max(lastNumber + 1, Date.now()));

function endSearch(number: number): void {
  getClaudeApi()
    .cancelSearch(number)
    .catch((error) => console.warn("could not end the search", error));
}

export type Answer =
  | { state: "none" }
  | { state: "asking" }
  | Exclude<ClaudeSearch, { state: "cancelled" }>;

/** Why there is no answer, or null. */
export function failureOf(answer: Answer, t: TFunction): string | null {
  switch (answer.state) {
    case "timedOut":
    case "noClaude":
      return t(`claude.search.${answer.state}`);
    case "outdated":
      return t("claude.search.outdated", { program: answer.program });
    case "failed":
      return t("claude.search.failed", { said: answer.said });
    default:
      return null;
  }
}

export type ClaudeQuestion = {
  answer: Answer;
  /** Gives null for a question that was cancelled or followed by another. */
  ask: (
    send: (number: number) => Promise<ClaudeSearch>,
  ) => Promise<Answer | null>;
  /** Ends the question that is open; an answer stays. */
  cancel: () => void;
  /** Also forgets the answer. */
  reset: () => void;
};

/** One question to Claude at a time. It ends when nobody waits for it. */
export function useClaudeQuestion(): ClaudeQuestion {
  const [answer, setAnswer] = useState<Answer>({ state: "none" });
  /** The question whose answer still counts; 0 for none. */
  const open = useRef(0);

  const end = useCallback(() => {
    const wasOpen = open.current !== 0;
    if (wasOpen) endSearch(open.current);
    open.current = 0;
    return wasOpen;
  }, []);
  useEffect(() => () => void end(), [end]);

  const cancel = useCallback(() => {
    if (end()) setAnswer({ state: "none" });
  }, [end]);
  const reset = useCallback(() => {
    end();
    setAnswer({ state: "none" });
  }, [end]);

  const ask = useCallback<ClaudeQuestion["ask"]>(async (send) => {
    const question = nextNumber();
    open.current = question;
    setAnswer({ state: "asking" });
    let next: Answer;
    try {
      const result = await send(question);
      next = result.state === "cancelled" ? { state: "none" } : result;
    } catch (error) {
      next = { state: "failed", said: errorMessage(error) };
    }
    if (open.current !== question) return null;
    open.current = 0;
    setAnswer(next);
    return next;
  }, []);

  return { answer, ask, cancel, reset };
}
