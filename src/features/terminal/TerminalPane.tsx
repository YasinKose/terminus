import { useRef } from "react";
import type { PtyApi } from "@/lib/tauri/pty";
import {
  getDefaultTerminalRuntimeRegistryIfInitialized,
  type TerminalRuntimeRegistry,
} from "@/features/terminal/runtime";
import { ResumeBar } from "@/features/claude/ResumeBar";
import { useSessionMemory } from "@/features/sessions/sessionMemory";
import { useUiStore } from "@/features/ui/uiStore";
import { useStoppedMemory } from "./stopped";
import { StoppedTerminal } from "./StoppedTerminal";
import { TerminalHost } from "./TerminalHost";
import { TerminalSearchBar } from "./TerminalSearchBar";
import { useTerminalStore } from "./terminalStore";
import { useTranslation } from "react-i18next";

export type TerminalPaneProps = {
  sessionId: string;
  projectId: string;
  profileId?: string | null;
  initialCwd?: string | null;
  tmuxSession?: string | null;
  cols?: number;
  rows?: number;
  focused?: boolean;
  registry?: TerminalRuntimeRegistry;
  ptyApi?: PtyApi;
};

export function TerminalPane({
  sessionId,
  projectId,
  profileId = null,
  initialCwd = null,
  tmuxSession = null,
  cols,
  rows,
  focused = false,
  registry,
  ptyApi,
}: TerminalPaneProps) {
  const { t } = useTranslation();
  const session = useTerminalStore((s) => s.sessions[sessionId]);
  const status = session?.status ?? "starting";
  const exitCode = session?.exitCode ?? null;
  const errorMessage = session?.error?.message ?? null;
  const restartRef = useRef<(() => void) | null>(null);
  const searchRequest = useUiStore((s) =>
    s.terminalSearch?.sessionId === sessionId ? s.terminalSearch : null,
  );
  const closeTerminalSearch = useUiStore((s) => s.closeTerminalSearch);
  const runtime = (
    registry ?? getDefaultTerminalRuntimeRegistryIfInitialized()
  )?.get(sessionId);
  const stopped = useStoppedMemory(sessionId);
  // Where it was stopped, until its new shell runs.
  const keptCwd = useSessionMemory((s) => s.entries[sessionId]?.cwd);

  if (stopped) {
    return (
      <StoppedTerminal
        sessionId={sessionId}
        projectId={projectId}
        memory={stopped}
        focused={focused}
      />
    );
  }

  return (
    <div className="flex h-full min-h-0 w-full min-w-0 flex-col overflow-hidden bg-surface-sunken">
      <ResumeBar sessionId={sessionId} />
      <div className="relative min-h-0 flex-1">
        <TerminalHost
          sessionId={sessionId}
          projectId={projectId}
          profileId={profileId}
          initialCwd={keptCwd ?? initialCwd}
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
