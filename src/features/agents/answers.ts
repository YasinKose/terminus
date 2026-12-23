import type { AgentQuestion } from "@/lib/tauri/claude";
import type { GivenAnswer } from "./pass";

/** What the user has done with one question so far. */
export type Draft = {
  /** Where the keyboard is; after the options comes their own answer. */
  cursor: number;
  /** Of several that can be chosen, the ones that are. */
  chosen: number[];
  own: string;
};

export const NEW_DRAFT: Draft = { cursor: 1, chosen: [], own: "" };

type Asked = Pick<AgentQuestion, "options" | "multiSelect">;

export const ownNumber = ({ options }: Asked) => options.length + 1;

/** Chooses it, or takes it back where several can be chosen. */
export function choose(asked: Asked, draft: Draft, number: number): Draft {
  if (!asked.multiSelect) return { ...draft, cursor: number };
  const chosen = draft.chosen.includes(number)
    ? draft.chosen.filter((other) => other !== number)
    : [...draft.chosen, number].sort((one, other) => one - other);
  return { ...draft, cursor: number, chosen };
}

/** The answer as it stands, or null when there is none yet. */
export function answerOf(asked: Asked, draft: Draft): GivenAnswer | null {
  const own = draft.own.trim() || null;
  if (asked.multiSelect) {
    const { chosen } = draft;
    return chosen.length > 0 || own !== null ? { chosen, own } : null;
  }
  if (draft.cursor !== ownNumber(asked)) {
    return { chosen: [draft.cursor], own: null };
  }
  return own === null ? null : { chosen: [], own };
}
