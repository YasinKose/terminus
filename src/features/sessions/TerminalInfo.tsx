import { InfoIcon } from "@/components/icons";
import {
  useEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import { useTranslation } from "react-i18next";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import {
  currentClaude,
  getClaudeApi,
  runsClaude,
} from "@/features/claude/resume";
import { resolveSplitCwd } from "@/features/terminal/splitCwd";
import { useTerminalStore } from "@/features/terminal/terminalStore";
import { useUiStore } from "@/features/ui/uiStore";
import type { ClaudeQuote, ClaudeRecap } from "@/lib/tauri/claude";
import { cn } from "@/lib/utils/cn";
import { useSessionMemory } from "./sessionMemory";
import { Since } from "./Since";
import { StateMark } from "./StateMark";
import { useWorkState } from "./useWorkState";

/** How long a card that stays open waits before it looks again. */
export const LOOK_AGAIN_MS = 5000;

export type Reading = {
  /** Where its shell is now. */
  cwd: string;
  /** Undefined without a session, null when there is no record of it. */
  recap: ClaudeRecap | null | undefined | "failed" | "unknown";
};

async function readRecap(sessionId: string): Promise<Reading["recap"]> {
  const claude = await currentClaude(sessionId);
  if (!claude) return claude === null ? "unknown" : undefined;
  try {
    return await getClaudeApi().recap(sessionId, claude);
  } catch (error) {
    console.warn("could not read the conversation", error);
    return "failed";
  }
}

/** What there is to tell about a terminal as long as somebody looks. */
export function useReading(
  sessionId: string,
  open: boolean,
  mark: RefObject<HTMLElement | null>,
): Reading | undefined {
  const [reading, setReading] = useState<Reading>();
  const claude = useSessionMemory((s) => s.entries[sessionId]?.claude);
  const isRunning = useTerminalStore((s) => runsClaude(s.sessions[sessionId]));
  useEffect(() => {
    if (!open) return;
    let current = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const read = async () => {
      // One that is kept open can be in a workspace that is not shown.
      const isSeen =
        document.visibilityState !== "hidden" &&
        mark.current !== null &&
        mark.current.getBoundingClientRect().width > 0 &&
        // Or behind a file that is shown in the place of the terminals.
        getComputedStyle(mark.current).visibility !== "hidden";
      if (isSeen) {
        const [cwd, recap] = await Promise.all([
          resolveSplitCwd(sessionId),
          readRecap(sessionId),
        ]);
        if (!current) return;
        setReading({ cwd, recap });
      }
      timer = setTimeout(() => void read(), LOOK_AGAIN_MS);
    };
    void read();
    return () => {
      current = false;
      clearTimeout(timer);
      // It says nothing about the next session, or the next time.
      setReading(undefined);
    };
  }, [sessionId, open, mark, claude, isRunning]);
  return reading;
}

/**
 * Tells what the work in a terminal is while the pointer or the keyboard is on
 * it, or as long as the user keeps it there. Nobody is asked for that: Claude
 * Code sums its work up by itself.
 */
export function TerminalInfo({
  sessionId,
  title,
}: {
  sessionId: string;
  title: string;
}) {
  const { t } = useTranslation();
  const isKept = useUiStore((s) => s.shownInfo[sessionId] === true);
  const toggle = useUiStore((s) => s.toggleInfo);
  const [isPointedAt, setPointedAt] = useState(false);
  const open = isKept || isPointedAt;
  const mark = useRef<HTMLButtonElement>(null);
  const reading = useReading(sessionId, open, mark);

  return (
    <Tooltip open={open} onOpenChange={setPointedAt}>
      <TooltipTrigger asChild>
        <button
          ref={mark}
          type="button"
          data-testid={`terminal-info-${sessionId}`}
          className={cn(
            "inline-flex size-6 shrink-0 items-center justify-center rounded-md outline-none transition-colors duration-150 hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/35",
            isKept ? "bg-accent text-foreground" : "text-muted-foreground",
          )}
          aria-label={t("terminalInfo.show", { name: title })}
          aria-pressed={isKept}
          // A click would close it, and take the keyboard from the terminal.
          onPointerDown={(event) => event.preventDefault()}
          onClick={(event) => {
            event.preventDefault();
            event.stopPropagation();
            setPointedAt(false);
            toggle(sessionId);
          }}
        >
          <InfoIcon aria-hidden className="size-3.5" />
        </button>
      </TooltipTrigger>
      <TooltipContent
        side="bottom"
        align="end"
        sideOffset={4}
        collisionPadding={8}
        // Its workspace can be left with the keyboard.
        hideWhenDetached
        className="w-80 max-w-[calc(100vw-1rem)] p-0 text-wrap"
        // The keyboard is still on the terminal, where it would stop Claude.
        onEscapeKeyDown={(event) => {
          // One that stays there is not in the way of the terminal.
          if (isKept) event.preventDefault();
          else event.stopPropagation();
        }}
        onPointerDownOutside={(event) => {
          if (mark.current?.contains(event.target as Node)) {
            event.preventDefault();
          }
        }}
      >
        <Card sessionId={sessionId} title={title} reading={reading} />
      </TooltipContent>
    </Tooltip>
  );
}

function Card({
  sessionId,
  title,
  reading,
}: {
  sessionId: string;
  title: string;
  reading: Reading | undefined;
}) {
  const { t } = useTranslation();
  const session = useTerminalStore((s) => s.sessions[sessionId]);
  const { state, since, question } = useWorkState(sessionId);
  const hasClaude = useSessionMemory((s) =>
    Boolean(s.entries[sessionId]?.claude),
  );
  const isRunning = runsClaude(session);
  const cwd = reading?.cwd || session?.cwd;

  return (
    <div className="flex max-h-(--radix-tooltip-content-available-height) flex-col gap-2 overflow-y-auto px-3 py-2.5 text-left break-words">
      <div>
        <div className="text-xs font-medium text-foreground">{title}</div>
        <div className="mt-0.5 flex items-start gap-1.5 text-muted-foreground">
          <span className="flex h-lh shrink-0 items-center">
            <StateMark state={state} />
          </span>
          <span className="min-w-0">
            <span className={cn(state === "blocked" && "text-status-warning")}>
              {t(`sessions.states.${state}`)}
            </span>
            {since === undefined ? null : (
              <>
                {" · "}
                <Since at={since} />
              </>
            )}
            {question ? ` · ${question}` : null}
          </span>
        </div>
      </div>
      {hasClaude || isRunning ? (
        <About reading={reading} />
      ) : (
        <Note>{t("terminalInfo.noClaude")}</Note>
      )}
      {hasClaude && !isRunning ? <Note>{t("terminalInfo.ended")}</Note> : null}
      {cwd ? (
        <div className="border-t border-border/70 pt-1.5 font-mono text-[10px] break-all text-muted-foreground">
          {cwd}
        </div>
      ) : null}
    </div>
  );
}

function About({ reading }: { reading: Reading | undefined }) {
  const { t } = useTranslation();
  if (!reading) return <Note>{t("terminalInfo.reading")}</Note>;
  const { recap } = reading;
  if (typeof recap === "string") return <Note>{t(`terminalInfo.${recap}`)}</Note>;
  const { summary, asked, told } = recap ?? {};
  // What was written before that is in it already.
  const isNews = !summary || (told?.at ?? 0) > (summary.at ?? 0);
  if (!summary && !asked && !told) {
    return <Note>{t("terminalInfo.empty")}</Note>;
  }
  return (
    <>
      {summary ? (
        <Quote label={t("terminalInfo.summary")} quote={summary} isWhole />
      ) : null}
      {asked ? <Quote label={t("terminalInfo.asked")} quote={asked} /> : null}
      {told && isNews ? (
        <Quote label={t("terminalInfo.told")} quote={told} />
      ) : null}
    </>
  );
}

function Quote({
  label,
  quote,
  isWhole,
}: {
  label: string;
  quote: ClaudeQuote;
  isWhole?: boolean;
}) {
  return (
    <div>
      <div className="text-[10px] text-muted-foreground">
        {label}
        {quote.at === null ? null : (
          <>
            {" · "}
            <Since at={quote.at} past />
          </>
        )}
      </div>
      <div
        className={cn(
          "text-foreground",
          isWhole ? "text-xs leading-[1.125rem]" : "line-clamp-3",
        )}
      >
        {quote.text}
      </div>
    </div>
  );
}

function Note({ children }: { children: ReactNode }) {
  return <div className="text-muted-foreground">{children}</div>;
}
