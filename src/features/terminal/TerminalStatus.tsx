import { cn } from "@/lib/utils/cn";
import {
  Activity,
  BellDot,
  CircleAlert,
  CircleDot,
  type LucideIcon,
} from "lucide-react";
import type { AttentionReason } from "@/features/notifications/programStatus";
import type { ActivityLevel } from "./activity";
import type { TerminalSessionStatus } from "./terminalStore";
import { useTranslation } from "react-i18next";

export type TerminalStatusProps = {
  status: TerminalSessionStatus;
  activity: ActivityLevel;
  unread: boolean;
  /** Why the terminal waits for the user, if it does. */
  attention: AttentionReason | null;
  title: string;
  className?: string;
};

const ATTENTION_CLASS: Record<AttentionReason, string> = {
  blocked: "text-amber-400",
  finished: "text-emerald-400",
  failed: "text-destructive",
  notice: "text-amber-400",
};

export function TerminalStatus({
  status,
  activity,
  unread,
  attention,
  title,
  className,
}: TerminalStatusProps) {
  const { t } = useTranslation();
  const running = status === "running";
  const indicator: {
    Icon: LucideIcon;
    label: string;
    className: string;
  } | null = attention
    ? {
        Icon: BellDot,
        label: t(`notifications.reasons.${attention}`),
        className: ATTENTION_CLASS[attention],
      }
    : unread
      ? {
          Icon: CircleDot,
          label: t("terminal.indicators.unread"),
          className: "text-sky-400",
        }
      : running && activity === "active"
        ? {
            Icon: Activity,
            label: t("terminal.indicators.active"),
            className: "text-emerald-400",
          }
        : status === "error"
          ? {
              Icon: CircleAlert,
              label: t("terminal.indicators.error"),
              className: "text-destructive",
            }
          : null;

  return (
    <span
      data-testid="terminal-status"
      data-status={status}
      data-activity={activity}
      data-unread={unread ? "true" : "false"}
      data-attention={attention ?? "none"}
      className={cn(
        "inline-flex min-w-0 items-center gap-1.5",
        className ?? "text-[10px] text-muted-foreground",
      )}
      title={`${title} · ${t(`terminal.status.${status}`)}`}
    >
      {indicator ? (
        <span
          data-terminal-indicator
          aria-label={indicator.label}
          title={indicator.label}
          className={`inline-flex shrink-0 ${indicator.className}`}
        >
          <indicator.Icon aria-hidden className="size-3" />
        </span>
      ) : null}
      <span className="min-w-0 truncate font-medium text-foreground">
        {title}
      </span>
    </span>
  );
}
