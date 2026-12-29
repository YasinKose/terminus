/** Which projects the user's Jira has, as far as their issues were read. */
export type JiraProjects = { site: string; codes: string[] } | null;

/** Where the keys of issues come up in a terminal. */
export type FoundKeys = {
  /** In its name or that of its Claude session. */
  named: string[];
  /** How many messages of its Claude session have each of them. */
  said: Record<string, number>;
  /** How many lines of the output have each of them, the newest one first. */
  shown: { key: string; lines: number }[];
};

export type RankedKey = { key: string; times: number };

export const NO_KEYS: FoundKeys = { named: [], said: {}, shown: [] };

/** With more than these the output is a list, such as one of commits. */
const MAX_SHOWN = 5;

const CODE = /^[A-Z][A-Z0-9_]*$/;

/** What was saved, without what cannot be the code of a project. */
export function parseJiraProjects(saved: unknown): JiraProjects {
  if (typeof saved !== "object" || saved === null) return null;
  const { site, codes } = saved as Record<string, unknown>;
  if (typeof site !== "string" || !Array.isArray(codes)) return null;
  const known = codes.filter(
    (code): code is string => typeof code === "string" && CODE.test(code),
  );
  return known.length > 0 ? { site, codes: [...new Set(known)] } : null;
}

/** A key as Jira writes it. The capital of i is İ on a Turkish keyboard. */
export const canonicalKey = (key: string): string =>
  key.toUpperCase().replaceAll("İ", "I");

/**
 * Finds the keys of issues of these projects in a text, whatever their case, in
 * the order in which they are there. Not a part of a longer word or number, so
 * neither ABC-123 in ABC-1234 nor in XABC-123.
 */
export function keyFinder(
  codes: readonly string[],
): (text: string) => string[] {
  const known = codes
    .filter((code) => CODE.test(code))
    .map((code) => code.replaceAll("I", "[Iİı]"));
  if (known.length === 0) return () => [];
  const key = new RegExp(
    `(?<![\\p{L}\\p{N}])(?:${known.join("|")})-[0-9]+`,
    "giu",
  );
  return (text) => (text.match(key) ?? []).map(canonicalKey);
}

/**
 * The most likely one first: what the name has, then what was said, then what is
 * only in the output. Among these the one that comes up most, and then the newest.
 */
export function rankKeys({ named, said, shown }: FoundKeys): RankedKey[] {
  const lines = new Map(shown.map((found) => [found.key, found.lines]));
  // Those that are not in the output any more are the oldest ones.
  const byAge = [...new Set([...lines.keys(), ...Object.keys(said)])];
  const times = (key: string) => said[key] ?? lines.get(key) ?? 1;
  const inOrder = (keys: string[]) =>
    keys
      .map((key) => ({ key, times: times(key) }))
      .sort((a, b) => b.times - a.times);
  const names = [...new Set(named)];
  const others = byAge.filter((key) => !names.includes(key));
  return [
    ...inOrder(names),
    ...inOrder(others.filter((key) => key in said)),
    ...inOrder(others.filter((key) => !(key in said))),
  ];
}

/** The one that the terminal is likely to be about. */
export function offeredKey(found: FoundKeys): string | null {
  const isTold = found.named.length > 0 || Object.keys(found.said).length > 0;
  if (!isTold && found.shown.length > MAX_SHOWN) return null;
  return rankKeys(found)[0]?.key ?? null;
}
