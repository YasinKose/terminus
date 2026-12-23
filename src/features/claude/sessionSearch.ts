import { useMemo, useState } from "react";
import type { ClaudeSession } from "@/lib/tauri/claude";
import { useClaudeQuestion, type Answer } from "./question";
import { getClaudeApi } from "./resume";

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

export type SessionSearch = {
  text: string;
  setText: (text: string) => void;
  answer: Answer;
  /** Sends the text to Claude. */
  ask: () => void;
  cancel: () => void;
  shown: { session: ClaudeSession; why: string | null }[];
};

/** Finds sessions by name while typing, or asks Claude what the text means. */
export function useSessionSearch(
  projectId: string,
  root: string,
  sessions: ClaudeSession[],
): SessionSearch {
  const [text, setText] = useState("");
  const { answer, ask, cancel, reset } = useClaudeQuestion();

  const shown = useMemo(() => {
    if (answer.state === "found") {
      return answer.matches.flatMap(({ id, why }) => {
        const session = sessions.find((one) => one.id === id);
        return session ? [{ session, why }] : [];
      });
    }
    // A question for Claude is no name to look for.
    const name = answer.state === "none" ? text : "";
    return filterSessions(sessions, name, root).map((session) => ({
      session,
      why: null,
    }));
  }, [answer, root, sessions, text]);

  return {
    text,
    setText: (next) => {
      reset();
      setText(next);
    },
    answer,
    ask: () => {
      if (!text.trim()) return;
      void ask((number) =>
        getClaudeApi().searchSessions(
          number,
          projectId,
          text,
          sessions.map(({ id }) => id),
        ),
      );
    },
    cancel,
    shown,
  };
}
