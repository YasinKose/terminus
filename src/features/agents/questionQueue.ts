import { useEffect, useMemo, useReducer } from "react";
import { getClaudeApi, runsClaude } from "@/features/claude/resume";
import { useAttentionStore } from "@/features/notifications/attention";
import type { AttentionReason } from "@/features/notifications/programStatus";
import {
  listTerminals,
  type KnownTerminal,
} from "@/features/sessions/everyTerminal";
import { useTerminalStore } from "@/features/terminal/terminalStore";
import type { ClaudeAsks, ClaudeLook } from "@/lib/tauri/claude";

export const LOOK_AGAIN_MS = 1_000;

/** What one agent asks. */
export type OpenQuestion = {
  /** Another one for each question, also in the same terminal. */
  key: string;
  terminal: KnownTerminal;
  look: ClaudeLook;
  asks: ClaudeAsks;
};

/** Questions before a turn that ended, and what waits longest first. */
function candidates(first: string | null): KnownTerminal[] {
  const { waiting, since } = useAttentionStore.getState();
  const { sessions } = useTerminalStore.getState();
  const reasons: AttentionReason[] = ["blocked", "finished"];
  const rank = ({ sessionId }: KnownTerminal) =>
    sessionId === first ? -1 : reasons.indexOf(waiting[sessionId]!);
  return listTerminals()
    .filter(
      ({ sessionId }) =>
        runsClaude(sessions[sessionId]) &&
        (sessionId === first || reasons.includes(waiting[sessionId]!)),
    )
    .sort(
      (a, b) =>
        rank(a) - rank(b) ||
        (since[a.sessionId] ?? 0) - (since[b.sessionId] ?? 0),
    );
}

/** What agents ask now. `first` was picked by the user and comes first. */
export async function findQuestions(
  first: string | null,
): Promise<OpenQuestion[]> {
  const found = await Promise.all(
    candidates(first).map(async (terminal) => {
      const { sessionId } = terminal;
      // It can have been closed since.
      const look = await getClaudeApi()
        .look(sessionId)
        .catch(() => null);
      const asks = look?.asks;
      if (!look || !asks) return [];
      const name =
        asks.kind === "questions" ? asks.call : `${asks.kind} ${look.since}`;
      const key = [sessionId, look.claude, name].join(" ");
      return [{ key, terminal, look, asks }];
    }),
  );
  return found.flat();
}

export type Walk = {
  /** Null before the first look. */
  open: OpenQuestion[] | null;
  /** All that count since the window was opened, in the order they came. */
  order: { key: string; count: number }[];
  /** Stays the same until the user goes on, also when it was answered. */
  current: OpenQuestion | null;
  answered: string[];
};

export type WalkStep =
  | { type: "opened" }
  | { type: "found"; open: OpenQuestion[] }
  | { type: "answered" }
  | { type: "next" };

export const START: Walk = { open: null, order: [], current: null, answered: [] };

const countOf = ({ asks }: OpenQuestion) =>
  asks.kind === "questions" ? asks.questions.length : 1;

/** The one after the current one, from the start again after the last. */
function following({ open, order, current }: Walk): OpenQuestion | null {
  const keys = order.map(({ key }) => key);
  const at = keys.indexOf(current?.key ?? "");
  const next = [...keys.slice(at + 1), ...keys.slice(0, Math.max(at, 0))];
  for (const key of next) {
    const found = open?.find((question) => question.key === key);
    if (found) return found;
  }
  return null;
}

export function walk(state: Walk, step: WalkStep): Walk {
  switch (step.type) {
    case "opened":
      return START;
    case "found": {
      const open = step.open.filter(({ key }) => !state.answered.includes(key));
      const isKept = (key: string) =>
        key === state.current?.key ||
        state.answered.includes(key) ||
        open.some((question) => question.key === key);
      const known = state.order.filter(({ key }) => isKept(key));
      const added = open.filter(({ key }) =>
        known.every((question) => question.key !== key),
      );
      const order = [
        ...known,
        ...added.map((question) => ({
          key: question.key,
          count: countOf(question),
        })),
      ];
      const same = open.find(({ key }) => key === state.current?.key);
      const current = same ?? state.current ?? open[0] ?? null;
      return { ...state, open, order, current };
    }
    case "answered": {
      const { current } = state;
      if (!current) return state;
      const next = {
        ...state,
        answered: [...state.answered, current.key],
        open: (state.open ?? []).filter(({ key }) => key !== current.key),
      };
      return { ...next, current: following(next) };
    }
    case "next":
      return { ...state, current: following(state) };
  }
}

export type Questions = Walk & {
  /** It was answered in its terminal, or taken back. */
  isGone: boolean;
  /** Another agent asks something too. */
  hasOther: boolean;
  /** How many of the questions come before the current one, and all of them. */
  before: number;
  total: number;
  go: (step: Extract<WalkStep, { type: "answered" | "next" }>) => void;
};

/** Goes through what agents ask while there is a `request`. */
export function useQuestions(
  request: { first: string | null } | null,
): Questions {
  const [state, go] = useReducer(walk, START);
  useEffect(() => {
    if (!request) return;
    let isCurrent = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    go({ type: "opened" });
    const lookAround = async () => {
      const open = await findQuestions(request.first);
      if (!isCurrent) return;
      go({ type: "found", open });
      timer = setTimeout(() => void lookAround(), LOOK_AGAIN_MS);
    };
    void lookAround();
    return () => {
      isCurrent = false;
      clearTimeout(timer);
    };
  }, [request]);

  return useMemo(() => {
    const { open, order, current } = state;
    const isOpen = open?.some(({ key }) => key === current?.key) ?? false;
    const at = order.findIndex(({ key }) => key === current?.key);
    const sum = (some: Walk["order"]) =>
      some.reduce((total, { count }) => total + count, 0);
    return {
      ...state,
      isGone: current !== null && !isOpen,
      hasOther: following(state) !== null,
      before: sum(order.slice(0, Math.max(at, 0))),
      total: sum(order),
      go,
    };
  }, [state]);
}
