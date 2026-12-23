import type { MouseEvent, ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { useAttentionStore } from "@/features/notifications/attention";
import type { KnownTerminal } from "@/features/sessions/everyTerminal";
import { workState } from "@/features/sessions/rowState";
import { Since } from "@/features/sessions/Since";
import { STATE_ICONS } from "@/features/sessions/stateIcons";
import { useTerminalStore } from "@/features/terminal/terminalStore";
import type { ClaudeQuote } from "@/lib/tauri/claude";
import { cn } from "@/lib/utils/cn";
import type { Evidence } from "./work";

export type Result = {
  terminal: KnownTerminal;
  /** Why it is there, in Claude's words. */
  why?: string | null;
  /** The same, when the user's own computer found it. */
  evidence?: Evidence;
  said?: ClaudeQuote | null;
};

export function ResultRow({
  id,
  result: { terminal, why, evidence, said },
  selected,
  tellsState,
  onPoint,
  onChoose,
}: {
  id: string;
  result: Result;
  selected: boolean;
  /** The user asked how it goes there, not only where it is. */
  tellsState: boolean;
  onPoint: (event: MouseEvent) => void;
  onChoose: () => void;
}) {
  const { t } = useTranslation();
  const { sessionId, title, place } = terminal;
  const session = useTerminalStore((s) => s.sessions[sessionId]);
  const waiting = useAttentionStore((s) => s.waiting[sessionId]);
  const program = useAttentionStore((s) => s.programs[sessionId]);
  const waitsSince = useAttentionStore((s) => s.since[sessionId]);
  const state = workState(session, waiting, program);
  const { Icon, className } = STATE_ICONS[state];
  const since = waitsSince ?? program?.since;
  const question = state === "blocked" ? program?.message : null;

  return (
    <div
      id={id}
      role="option"
      aria-selected={selected}
      className={cn(
        "group/result flex cursor-pointer items-start gap-2.5 rounded-lg px-2.5 py-2 text-xs",
        selected ? "bg-accent text-accent-foreground" : "text-muted-foreground",
      )}
      onMouseMove={onPoint}
      onClick={onChoose}
    >
      <Icon aria-hidden className={cn("mt-px size-3.5 shrink-0", className)} />
      <span className="min-w-0 flex-1">
        <span className="flex items-baseline gap-2">
          <span className="min-w-0 truncate font-medium text-foreground">
            {title}
          </span>
          <span className="min-w-0 flex-1 truncate text-right text-[11px] text-muted-foreground">
            {place}
          </span>
        </span>
        {tellsState ? (
          <Line>
            <span
              className={cn(
                "shrink-0",
                state === "blocked" && "text-status-warning",
              )}
            >
              {t(`sessions.states.${state}`)}
            </span>
            {since === undefined ? null : (
              <span className="shrink-0 tabular-nums">
                {"· "}
                <Since at={since} />
              </span>
            )}
            {question || evidence ? (
              <span className="truncate">
                {"· "}
                {question ?? t(`terminalFinder.work.${evidence!}`)}
              </span>
            ) : null}
          </Line>
        ) : null}
        {why ? <Line>{why}</Line> : null}
        {said ? (
          <Line>
            <span className="shrink-0">
              {t(
                said.fromUser
                  ? "terminalFinder.work.you"
                  : "terminalFinder.work.claude",
              )}
              {said.at === null ? null : (
                <>
                  {", "}
                  <Since at={said.at} past />
                </>
              )}
              {":"}
            </span>
            <span className="truncate text-foreground/85" title={said.text}>
              {said.text}
            </span>
          </Line>
        ) : null}
      </span>
      {tellsState ? (
        <span
          aria-hidden
          className={cn(
            "mt-0.5 shrink-0 self-center rounded-md border border-border px-2 py-1 text-[11px] text-foreground",
            selected ? "bg-background/60" : "opacity-70 group-hover/result:opacity-100",
          )}
        >
          {t("terminalFinder.open")}
        </span>
      ) : null}
    </div>
  );
}

function Line({ children }: { children: ReactNode }) {
  return (
    <span className="mt-0.5 flex min-w-0 gap-1 truncate text-[11px] text-muted-foreground">
      {typeof children === "string" ? (
        <span className="truncate">{children}</span>
      ) : (
        children
      )}
    </span>
  );
}
