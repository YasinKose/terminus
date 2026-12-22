import { useRef } from "react";
import type { PtyApi } from "@/lib/tauri/pty";
import {
  getDefaultTerminalRuntimeRegistryIfInitialized,
  type TerminalRuntimeRegistry,
} from "@/features/terminal/runtime";
import { ResumeBar } from "@/features/claude/ResumeBar";
import { useAttentionStore } from "@/features/notifications/attention";
import { useUiStore } from "@/features/ui/uiStore";
import { TerminalHost } from "./TerminalHost";
import { TerminalSearchBar } from "./TerminalSearchBar";
import { TerminalStatus } from "./TerminalStatus";
import { useTerminalStore } from "./terminalStore";
import { cn } from "@/lib/utils/cn";
import { useTranslation } from "react-i18next";

export type TerminalPaneProps = {
  sessionId: string;
  projectId: string;
  title?: string;
  profileId?: string | null;
  initialCwd?: string | null;
  tmuxSession?: string | null;
  cols?: number;
  rows?: number;
  focused?: boolean;
  registry?: TerminalRuntimeRegistry;
  ptyApi?: PtyApi;
  onRequestClose?: () => void;
  showChrome?: boolean;
};

export function TerminalPane({
  sessionId,
  projectId,
  title,
  profileId = null,
  initialCwd = null,
  tmuxSession = null,
  cols,
  rows,
  focused = false,
  registry,
  ptyApi,
  onRequestClose,
  showChrome = true,
}: TerminalPaneProps) {
  const { t } = useTranslation();
  const session = useTerminalStore((s) => s.sessions[sessionId]);
  const status = session?.status ?? "starting";
  const displayTitle = session?.title || title || t("terminal.defaultTitle");
  const exitCode = session?.exitCode ?? null;
  const errorMessage = session?.error?.message ?? null;
  const activity = session?.activity ?? "quiet";
  const unread = session?.unread ?? false;
  const attention = useAttentionStore((s) => s.waiting[sessionId] ?? null);
  const restartRef = useRef<(() => void) | null>(null);
  const searchRequest = useUiStore((s) =>
    s.terminalSearch?.sessionId === sessionId ? s.terminalSearch : null,
  );
  const closeTerminalSearch = useUiStore((s) => s.closeTerminalSearch);
  const runtime = (
    registry ?? getDefaultTerminalRuntimeRegistryIfInitialized()
  )?.get(sessionId);

  return (
    <div
      className={cn(
        "flex h-full min-h-0 w-full min-w-0 flex-col overflow-hidden bg-surface-sunken",
        showChrome && "border border-border",
      )}
    >
      {showChrome ? (
        <div className="flex h-8 shrink-0 items-center justify-between gap-2 border-b border-border bg-chrome px-2 text-xs text-muted-foreground">
          <TerminalStatus
            status={status}
            activity={activity}
            unread={unread}
            attention={attention}
            title={displayTitle}
            className="min-w-0 flex-1"
          />
          <div className="flex shrink-0 items-center gap-2">
            <span className="tabular-nums opacity-70">
              {t(`terminal.status.${status}`)}
            </span>
            {onRequestClose ? (
              <button
                type="button"
                data-testid={`close-terminal-${sessionId}`}
                className="inline-flex size-6 items-center justify-center rounded-md text-muted-foreground transition-colors duration-150 hover:bg-destructive/15 hover:text-destructive"
                aria-label={t("terminal.close")}
                onClick={(e) => {
                  e.stopPropagation();
                  onRequestClose();
                }}
              >
                ×
              </button>
            ) : null}
          </div>
        </div>
      ) : null}
      <ResumeBar sessionId={sessionId} />
      <div className="relative min-h-0 flex-1">
        <TerminalHost
          sessionId={sessionId}
          projectId={projectId}
          profileId={profileId}
          initialCwd={initialCwd}
          tmuxSession={tmuxSession}
          cols={cols}
          rows={rows}
          focused={focused}
          registry={registry}
          ptyApi={ptyApi}
          restartRef={restartRef}
        />
        {searchRequest ? (
          <TerminalSearchBar
            runtime={runtime}
            requestId={searchRequest.requestId}
            onClose={closeTerminalSearch}
          />
        ) : null}
        {(status === "exited" || status === "error") && (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-background/85 p-4 text-center">
            <p className="text-sm text-muted-foreground">
              {status === "exited"
                ? exitCode !== null
                  ? t("terminal.processExitedCode", { code: exitCode })
                  : t("terminal.processExited")
                : (errorMessage ?? t("terminal.error"))}
            </p>
            <button
              type="button"
              className="inline-flex h-8 items-center justify-center rounded-md bg-primary px-3 text-sm font-medium text-primary-foreground hover:opacity-90"
              onClick={() => restartRef.current?.()}
            >
              {t("terminal.restart")}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
