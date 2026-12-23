import { DownloadSimpleIcon } from "@/components/icons";
import { useEffect } from "react";
import { useTranslation } from "react-i18next";
import { useProfileStore } from "@/features/profiles/profileStore";
import { reportError } from "@/lib/errors";
import {
  checkClaude,
  openClaudeImport,
  useClaudeImport,
} from "./claudeImport";

/** Only where Claude Code was used; to everyone else it would mean nothing. */
export function ImportClaudeButton({ projectId }: { projectId: string }) {
  const { t } = useTranslation();
  const available = useClaudeImport((s) => s.available);
  const profile = useProfileStore((s) => s.getDefault());

  useEffect(() => {
    checkClaude(projectId).catch((error) => {
      console.warn("could not look for Claude sessions", error);
    });
  }, [profile, projectId]);

  if (!available) return null;
  return (
    <div className="shrink-0 border-t border-border/80 p-1.5">
      <button
        type="button"
        className="flex h-8 w-full min-w-0 items-center gap-2 rounded-md px-2 text-left text-xs text-muted-foreground outline-none transition-colors duration-150 hover:bg-accent/60 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
        onClick={() => {
          openClaudeImport(projectId).catch((error) =>
            reportError(t("claude.import.failed"), error),
          );
        }}
      >
        <DownloadSimpleIcon aria-hidden className="size-3.5 shrink-0" />
        <span className="truncate">{t("claude.import.button")}</span>
      </button>
    </div>
  );
}
