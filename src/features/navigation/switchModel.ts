export type Direction = 1 | -1;

type Facts = {
  current: string | null;
  /** The ones used last, the latest first. */
  recent: readonly string[];
  isStarted: (sessionId: string) => boolean;
};

/** The current terminal, those used last, the other running ones, the rest. */
export function orderForSwitching(
  open: readonly string[],
  { current, recent, isStarted }: Facts,
): string[] {
  const wanted = [current, ...recent, ...open.filter(isStarted), ...open];
  return [...new Set(wanted)].filter(
    (id): id is string => id !== null && open.includes(id),
  );
}

/** Where a short press leads: never to one that it would have to start. */
export function firstStop(
  ids: readonly string[],
  { current, isStarted }: Pick<Facts, "current" | "isStarted">,
  direction: Direction,
): string | null {
  const others = ids.filter((id) => id !== current && isStarted(id));
  return (direction > 0 ? others[0] : others.at(-1)) ?? current;
}

export function stepFrom(
  ids: readonly string[],
  at: string | null,
  direction: Direction,
): string | null {
  const from = at === null ? -1 : ids.indexOf(at);
  if (from < 0) return (direction > 0 ? ids[0] : ids.at(-1)) ?? null;
  return ids[(from + direction + ids.length) % ids.length] ?? null;
}
