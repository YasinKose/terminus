import { useTranslation } from "react-i18next";
import { cn } from "@/lib/utils/cn";

export function WaitingBadge({
  count,
  testId,
  className,
}: {
  count: number;
  testId: string;
  className?: string;
}) {
  const { t } = useTranslation();
  if (count === 0) return null;
  return (
    <span
      data-testid={testId}
      className={cn(
        "inline-flex h-4 min-w-4 shrink-0 items-center justify-center rounded-full bg-status-warning px-1 font-mono text-[10px] font-semibold text-background tabular-nums",
        className,
      )}
    >
      <span aria-hidden>{count > 99 ? "99+" : count}</span>
      <span className="sr-only">
        {t("notifications.waitingCount", { count })}
      </span>
    </span>
  );
}
