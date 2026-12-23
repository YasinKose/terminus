import { useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";

const TICK_MS = 20_000;
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

let now = Date.now();
let timer: ReturnType<typeof setInterval> | undefined;
const listeners = new Set<() => void>();

function subscribe(listener: () => void): () => void {
  if (listeners.size === 0) {
    now = Date.now();
    timer = setInterval(() => {
      now = Date.now();
      for (const tell of listeners) tell();
    }, TICK_MS);
  }
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) clearInterval(timer);
  };
}

function largestUnit(span: number): [number, "minute" | "hour" | "day"] {
  if (span < HOUR) return [Math.floor(span / MINUTE), "minute"];
  if (span < DAY) return [Math.floor(span / HOUR), "hour"];
  return [Math.floor(span / DAY), "day"];
}

/** How long ago `at` was; 0 minutes when it is just now. */
export function useElapsed(at: number): ReturnType<typeof largestUnit> {
  // One clock for all of them; what is new since its last tick is just now.
  return largestUnit(
    Math.max(0, useSyncExternalStore(subscribe, () => now) - at),
  );
}

/** How long ago `at` was, such as "3 min" or, with `past`, "3 min. ago". */
export function Since({ at, past }: { at: number; past?: boolean }) {
  const { t, i18n } = useTranslation();
  const [amount, unit] = useElapsed(at);
  if (amount === 0) return t("sessions.justNow");
  return past
    ? new Intl.RelativeTimeFormat(i18n.language, { style: "short" }).format(
        -amount,
        unit,
      )
    : new Intl.NumberFormat(i18n.language, {
        style: "unit",
        unit,
        unitDisplay: "short",
      }).format(amount);
}
