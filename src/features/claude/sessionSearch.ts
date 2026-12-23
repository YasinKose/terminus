import { useEffect, useMemo, useRef, useState } from "react";
import type { ClaudeMatch, ClaudeSession } from "@/lib/tauri/claude";
import { errorMessage } from "@/lib/errors";
import { getClaudeApi } from "./resume";

let lastNumber = 0;
/** Also higher than those from before the page was loaded again. */
export const nextNumber = () => (lastNumber = Math.max(lastNumber + 1, Date.now()));

function endSearch(number: number): void {
  getClaudeApi()
    .cancelSearch(number)
    .catch((error) => console.warn("could not end the search", error));
}

/** Alike for ı, i and İ, and with or without accents. */
const fold = (text: string) =>
  text
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/ı/g, "i");

/** The sessions that have every word in their name, folder or branch. */
export function filterSessions(
  sessions: ClaudeSession[],
  text: string,
  root: string,
): ClaudeSession[] {
  const words = fold(text).split(/\s+/).filter(Boolean);
  if (words.length === 0) return sessions;
  return sessions.filter(({ title, cwd, branch }) => {
    const about = fold(
      [title, cwd.slice(root.length), branch].filter(Boolean).join("\n"),
    );
    return words.every((word) => about.includes(word));
  });
}

type Answer =
  | { state: "none" }
  | { state: "asking" }
  | { state: "found"; matches: ClaudeMatch[] }
  | { state: "timedOut" }
  | { state: "noClaude" }
  | { state: "failed"; said: string };

export type SessionSearch = {
  text: string;
  setText: (text: string) => void;
  smart: boolean;
  setSmart: (smart: boolean) => void;
  answer: Answer;
  ask: () => void;
  cancel: () => void;
  /** Shows only a part of the sessions. */
  filtering: boolean;
  shown: { session: ClaudeSession; why: string | null }[];
};

/** Finds sessions by name, or by what Claude makes of a description. */
export function useSessionSearch(
  projectId: string,
  root: string,
  sessions: ClaudeSession[],
): SessionSearch {
  const [text, setText] = useState("");
  const [smart, setSmart] = useState(false);
  const [answer, setAnswer] = useState<Answer>({ state: "none" });
  /** The question whose answer still counts; 0 for none. */
  const open = useRef(0);

  const cancel = () => {
    if (open.current === 0) return;
    endSearch(open.current);
    open.current = 0;
    setAnswer({ state: "none" });
  };

  useEffect(
    () => () => {
      if (open.current !== 0) endSearch(open.current);
      open.current = 0;
    },
    [],
  );

  const ask = async () => {
    if (!text.trim()) return;
    const question = nextNumber();
    open.current = question;
    setAnswer({ state: "asking" });
    let next: Answer;
    try {
      const result = await getClaudeApi().searchSessions(
        question,
        projectId,
        text,
        sessions.map(({ id }) => id),
      );
      next = result.state === "cancelled" ? { state: "none" } : result;
    } catch (error) {
      next = { state: "failed", said: errorMessage(error) };
    }
    if (open.current !== question) return;
    open.current = 0;
    setAnswer(next);
  };

  const filtering = smart ? answer.state === "found" : text.trim() !== "";
  const shown = useMemo(() => {
    if (smart && answer.state === "found") {
      return answer.matches.flatMap(({ id, why }) => {
        const session = sessions.find((one) => one.id === id);
        return session ? [{ session, why }] : [];
      });
    }
    return filterSessions(sessions, smart ? "" : text, root).map((session) => ({
      session,
      why: null,
    }));
  }, [answer, root, sessions, smart, text]);

  return {
    text,
    setText,
    smart,
    setSmart: (next) => {
      cancel();
      setAnswer({ state: "none" });
      // A description is no name to look for.
      if (!next) setText("");
      setSmart(next);
    },
    answer,
    ask: () => void ask(),
    cancel,
    filtering,
    shown,
  };
}
