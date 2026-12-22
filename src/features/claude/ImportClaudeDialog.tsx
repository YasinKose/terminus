import { LoaderCircle } from "lucide-react";
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useProjectStore } from "@/features/projects/projectStore";
import { reportError } from "@/lib/errors";
import type { ClaudeSession } from "@/lib/tauri/claude";
import {
  closeClaudeImport,
  importClaudeSessions,
  preselected,
  useClaudeImport,
} from "./claudeImport";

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

function SessionChoice({
  projectId,
  root,
  sessions,
}: {
  projectId: string;
  root: string;
  sessions: ClaudeSession[];
}) {
  const { t, i18n } = useTranslation();
  const [chosen, setChosen] = useState(
    () => new Set(preselected(sessions, Date.now())),
  );
  const [saving, setSaving] = useState(false);
  const date = useMemo(
    () =>
      new Intl.DateTimeFormat(i18n.language, {
        dateStyle: "medium",
        timeStyle: "short",
      }),
    [i18n.language],
  );
  const selectable = sessions.filter(({ running }) => !running);
  const all = selectable.length > 0 && chosen.size === selectable.length;

  if (sessions.length === 0) {
    return (
      <>
        <p className="py-8 text-center text-sm text-muted-foreground">
          {t("claude.import.empty")}
        </p>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={closeClaudeImport}>
            {t("common.actions.close")}
          </Button>
        </DialogFooter>
      </>
    );
  }

  const submit = async () => {
    setSaving(true);
    try {
      await importClaudeSessions(
        projectId,
        sessions.filter(({ id }) => chosen.has(id)),
      );
      toast.success(t("claude.import.done", { count: chosen.size }));
      closeClaudeImport();
    } catch (error) {
      setSaving(false);
      reportError(t("claude.import.failed"), error);
    }
  };

  return (
    <form
      className="space-y-4"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <div>
        <label className="flex h-8 items-center gap-2.5 px-2 text-xs text-muted-foreground">
          <input
            type="checkbox"
            className="size-4 accent-primary"
            checked={all}
            disabled={selectable.length === 0}
            onChange={() =>
              setChosen(new Set(all ? [] : selectable.map(({ id }) => id)))
            }
          />
          {t("claude.import.selectAll")}
        </label>
        <ul className="max-h-80 overflow-y-auto overscroll-contain rounded-lg border border-border p-1">
          {sessions.map(({ id, title, cwd, branch, updatedAt, running }) => {
            const folder = cwd.slice(root.length).replace(/^[/\\]/, "");
            return (
              <li
                key={id}
                className="[contain-intrinsic-size:auto_2.75rem] [content-visibility:auto]"
              >
                <label className="flex items-start gap-2.5 rounded-md px-2 py-1.5 transition-colors duration-150 hover:bg-accent/60 has-disabled:opacity-60 has-disabled:hover:bg-transparent">
                  <input
                    type="checkbox"
                    className="mt-0.5 size-4 shrink-0 accent-primary"
                    checked={chosen.has(id)}
                    disabled={running}
                    onChange={() =>
                      setChosen((current) => {
                        const next = new Set(current);
                        if (!next.delete(id)) next.add(id);
                        return next;
                      })
                    }
                  />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm">
                      {title ?? t("claude.untitled")}
                    </span>
                    <span className="block truncate text-xs text-muted-foreground tabular-nums">
                      {[
                        running
                          ? t("claude.import.running")
                          : date.format(updatedAt),
                        folder,
                        branch,
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                    </span>
                  </span>
                </label>
              </li>
            );
          })}
        </ul>
      </div>
      <DialogFooter>
        <Button type="button" variant="outline" onClick={closeClaudeImport}>
          {t("claude.import.skip")}
        </Button>
        <Button type="submit" disabled={chosen.size === 0 || saving}>
          {t("claude.import.submit", { count: chosen.size })}
        </Button>
      </DialogFooter>
    </form>
  );
}
