import { LoaderCircle } from "lucide-react";
import { useTranslation } from "react-i18next";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useProjectStore } from "@/features/projects/projectStore";
import { closeClaudeImport, useClaudeImport } from "./claudeImport";
import { SessionChoice } from "./SessionChoice";

/** Lets the user choose which Claude sessions of a project to bring in. */
export function ImportClaudeDialog() {
  const { t } = useTranslation();
  const { projectId, sessions } = useClaudeImport();
  const project = useProjectStore((s) =>
    s.projects.find(({ id }) => id === projectId),
  );

  return (
    <Dialog
      open={project !== undefined}
      onOpenChange={(open) => {
        if (!open) closeClaudeImport();
      }}
    >
      <DialogContent className="sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>{t("claude.import.title")}</DialogTitle>
          <DialogDescription>
            {t("claude.import.description", {
              name: project?.displayName ?? "",
            })}
          </DialogDescription>
        </DialogHeader>
        {project && sessions ? (
          <SessionChoice
            projectId={project.id}
            root={project.canonicalPath}
            sessions={sessions}
          />
        ) : (
          <div
            role="status"
            className="flex items-center justify-center gap-2 py-10 text-sm text-muted-foreground"
          >
            <LoaderCircle
              aria-hidden
              className="size-4 animate-spin motion-reduce:animate-none"
            />
            {t("claude.import.loading")}
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
