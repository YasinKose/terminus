import { useTranslation } from "react-i18next";
import { useElapsed } from "@/features/sessions/Since";

/** After so many days, the date says more. */
const MAX_DAYS = 30;
/** Clocks differ a little, but what is further ahead did not happen just now. */
const MAX_AHEAD_MS = 5 * 60_000;

/** Jira writes +0300, which not every WebKit can read. */
const timeOf = (text: string): number =>
  Date.parse(text.replace(/([+-]\d{2})(\d{2})$/, "$1:$2"));

/** Such as "3 min. ago", for a sentence. */
export function useWhen(at: number): string {
  const { t, i18n } = useTranslation();
  const [amount, unit] = useElapsed(at);
  const isAhead = at - Date.now() > MAX_AHEAD_MS;
  if (isAhead || (unit === "day" && amount > MAX_DAYS)) {
    return new Intl.DateTimeFormat(i18n.language, {
      dateStyle: "medium",
    }).format(at);
  }
  if (amount === 0) return t("sessions.justNow");
  return new Intl.RelativeTimeFormat(i18n.language, { style: "short" }).format(
    -amount,
    unit,
  );
}

/** A time that Jira has written. One that cannot be read stays as it is. */
export function When({
  written,
  className,
}: {
  written: string;
  className?: string;
}) {
  const at = timeOf(written);
  if (Number.isNaN(at)) return <span className={className}>{written}</span>;
  return <KnownTime at={at} className={className} />;
}

function KnownTime({ at, className }: { at: number; className?: string }) {
  const { i18n } = useTranslation();
  const when = useWhen(at);
  return (
    <time
      dateTime={new Date(at).toISOString()}
      title={new Intl.DateTimeFormat(i18n.language, {
        dateStyle: "long",
        timeStyle: "short",
      }).format(at)}
      className={className}
    >
      {when}
    </time>
  );
}
