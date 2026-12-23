import { useTranslation } from "react-i18next";
import { StateMark } from "@/features/sessions/StateMark";
import { useRowState } from "@/features/sessions/useWorkState";
import { cn } from "@/lib/utils/cn";

/** The name of a terminal with the same mark as in the list. */
export function TerminalStatus({
  sessionId,
  title,
  className,
}: {
  sessionId: string;
  title: string;
  className?: string;
}) {
  const { t } = useTranslation();
  const state = useRowState(sessionId);
  const label = t(`sessions.states.${state}`);

  return (
    <span
      data-testid="terminal-status"
      data-state={state}
      className={cn("inline-flex min-w-0 items-center gap-2", className)}
      title={`${title} · ${label}`}
    >
      <span role="img" aria-label={label} className="inline-flex shrink-0">
        <StateMark state={state} />
      </span>
      <span className="min-w-0 truncate font-medium text-foreground">
        {title}
      </span>
    </span>
  );
}
