import { useEffect, useState } from "react";
import type { ErrorPayload } from "@/lib/tauri/commands";
import type { JiraContext } from "@/lib/tauri/jira";
import { getJiraApi, nextJiraNumber, payloadOf } from "./jiraStore";

/** Rust gives no more at once. */
const MAX_AT_ONCE = 5;

/** By key; null for an issue that Jira does not have, or not for this account. */
type Titles = Record<string, string | null>;

export type ReadTitles = {
  /** Whose Jira they are from. Null until that is known. */
  context: JiraContext | null;
  titles: Titles;
  /** Why nothing more is read until `again`. */
  error: ErrorPayload | null;
  again: () => void;
};

/**
 * Checks whose Jira it is and reads the titles of the issues that are wanted from
 * that one, the first ones first, one request at a time. The one that is under way
 * ends as soon as others are wanted, or nobody is there any more.
 */
export function useTitles(keysOf: (site: string) => string[]): ReadTitles {
  const [context, setContext] = useState<JiraContext | null>(null);
  const [titles, setTitles] = useState<Titles>({});
  const [error, setError] = useState<ErrorPayload | null>(null);
  const keys = context ? new Set(keysOf(context.site)) : [];
  const missing = [...keys].filter((key) => !(key in titles));
  const wanted = missing.slice(0, MAX_AT_ONCE).join(" ");
  const isDone = error !== null || (context !== null && wanted === "");

  useEffect(() => {
    if (isDone) return;
    const api = getJiraApi();
    const number = nextJiraNumber();
    let isAwaited = true;
    const settle =
      <T,>(take: (answer: T) => void) =>
      (answer: T) => {
        if (!isAwaited) return;
        isAwaited = false;
        take(answer);
      };
    const fail = settle((reason: unknown) => setError(payloadOf(reason)));
    if (!context) {
      api.check(number).then(settle(setContext), fail);
    } else {
      const those = wanted.split(" ");
      api.titles(context, those, number).then(
        settle((found) => {
          const known = new Map(found.map(({ key, title }) => [key, title]));
          const read = those.map((key) => [key, known.get(key) ?? null]);
          setTitles((all) => ({ ...all, ...Object.fromEntries(read) }));
        }),
        fail,
      );
    }
    return () => {
      if (!isAwaited) return;
      isAwaited = false;
      api
        .cancel(number)
        .catch((why) => console.warn("could not end the Jira request", why));
    };
  }, [context, isDone, wanted]);

  return {
    context,
    titles,
    error,
    // It can be another account by now, which knows other issues.
    again: () => {
      setContext(null);
      setTitles({});
      setError(null);
    },
  };
}
