import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { useProjectStore } from "@/features/projects/projectStore";
import { oneAnswerPerKey } from "@/lib/utils/dropHeldKey";
import {
  absolutePath,
  fileName,
  useEditorStore,
  type EditorTab,
} from "./editorStore";
import { saveAll } from "./saveTab";
import { placeName } from "./treePlace";

const SHOWN_FILES = 8;
/** A disk that does not answer must not keep the user here. */
const PATIENCE_MS = 5_000;

type UnsavedDialogProps = {
  tabIds: string[];
  /** With the files whose text the user gives up; none after Save. */
  onSettled: (discarded: string[]) => void;
  /** Also when something could not be saved. */
  onCancel: () => void;
};

/** Asks before text is lost that is not on the disk. Closes nothing itself. */
export function UnsavedDialog({
  tabIds,
  onSettled,
  onCancel,
}: UnsavedDialogProps) {
  const { t } = useTranslation();
  // As they are when it asks: one that is saved meanwhile stays in the list.
  const [tabs] = useState(() =>
    useEditorStore.getState().tabs.filter(({ id }) => tabIds.includes(id)),
  );
  const projects = useProjectStore((s) => s.projects);
  const [phase, setPhase] = useState<"asking" | "saving" | "slow">("asking");
  const saving = useRef<AbortController | null>(null);
  const saveRef = useRef<HTMLButtonElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);

  const hasProjects = new Set(tabs.map(({ projectId }) => projectId)).size > 1;
  /** The file, and where it is as far as that is needed to know which one. */
  const describe = (tab: EditorTab) => {
    const project = projects.find(({ id }) => id === tab.projectId);
    const place = placeName(tab.root, project);
    const sameElsewhere = tabs.filter(
      ({ projectId, path, root }) =>
        projectId === tab.projectId && path === tab.path && root !== tab.root,
    );
    const places = new Set<string | undefined>();
    if (hasProjects) places.add(project?.displayName);
    if (sameElsewhere.length > 0) places.add(place);
    const isUnclear = sameElsewhere.some(
      ({ root }) => placeName(root, project) === place,
    );
    return {
      file: isUnclear ? absolutePath(tab) : tab.path,
      where: [...places].filter(Boolean).join(" · "),
    };
  };

  useEffect(() => () => saving.current?.abort(), []);
  useEffect(() => {
    if (phase === "slow") cancelRef.current?.focus();
    if (phase !== "saving") return;
    const timer = window.setTimeout(() => setPhase("slow"), PATIENCE_MS);
    return () => window.clearTimeout(timer);
  }, [phase]);

  const save = async () => {
    const { signal } = (saving.current = new AbortController());
    setPhase("saving");
    const isSaved = await saveAll(tabIds, signal);
    if (signal.aborted) return;
    setPhase("asking");
    if (isSaved) onSettled([]);
    else onCancel();
  };

  return (
    <AlertDialog
      open
      onOpenChange={(open) => {
        if (open || phase === "saving") return;
        saving.current?.abort();
        onCancel();
      }}
    >
      <AlertDialogContent
        data-testid="unsaved-dialog"
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          saveRef.current?.focus();
        }}
        {...oneAnswerPerKey}
      >
        <AlertDialogHeader>
          <AlertDialogTitle className="min-w-0 break-words">
            {t("editor.unsavedText.title", {
              count: tabs.length,
              name: fileName(tabs[0]?.path ?? ""),
            })}
          </AlertDialogTitle>
          <AlertDialogDescription asChild>
            <div className="w-full min-w-0 space-y-2.5">
              <p>{t("editor.unsavedText.description")}</p>
              <ul className="max-h-56 overflow-y-auto rounded-lg border border-border/80 bg-surface-sunken/70 px-3 py-2 font-mono text-xs leading-5 text-foreground">
                {tabs.slice(0, SHOWN_FILES).map((tab) => {
                  const { file, where } = describe(tab);
                  return (
                    <li key={tab.id} className="flex items-baseline gap-3">
                      <span className="min-w-0 flex-1 break-all" translate="no">
                        {file}
                      </span>
                      {where ? (
                        <span
                          className="max-w-44 shrink-0 text-right font-sans break-words text-muted-foreground"
                          translate="no"
                        >
                          {where}
                        </span>
                      ) : null}
                    </li>
                  );
                })}
              </ul>
              {tabs.length > SHOWN_FILES ? (
                <p>
                  {t("editor.unsavedText.more", {
                    count: tabs.length - SHOWN_FILES,
                  })}
                </p>
              ) : null}
              {phase === "slow" ? (
                <p role="status" className="text-status-warning">
                  {t("editor.unsavedText.slow")}
                </p>
              ) : null}
            </div>
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <Button
            variant="destructive"
            disabled={phase !== "asking"}
            onClick={() => onSettled(tabIds)}
          >
            {t("editor.unsavedText.discard")}
          </Button>
          <AlertDialogCancel ref={cancelRef} disabled={phase === "saving"}>
            {t("common.actions.cancel")}
          </AlertDialogCancel>
          <Button
            ref={saveRef}
            disabled={phase !== "asking"}
            onClick={() => void save()}
          >
            {t(phase === "asking" ? "common.actions.save" : "common.states.saving")}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
