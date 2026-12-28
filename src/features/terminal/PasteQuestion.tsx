import { useTranslation } from "react-i18next";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { useUiStore } from "@/features/ui/uiStore";
import { dropHeldKey } from "@/lib/utils/dropHeldKey";
import { pasteAnyway } from "./paste";
import { getDefaultTerminalRuntimeRegistryIfInitialized } from "./runtime";

const SHOWN_LINES = 3;

/** Asks before several lines go to a shell that would run each of them. */
export function PasteQuestion() {
  const { t } = useTranslation();
  const question = useUiStore((s) => s.pasteQuestion);
  const setQuestion = useUiStore((s) => s.setPasteQuestion);
  if (!question) return null;
  const { sessionId, text } = question;
  const lines = text.split(/\r\n|\r|\n/);
  const count = lines.length;
  const hidden = count - SHOWN_LINES;

  return (
    <AlertDialog
      open
      onOpenChange={(open) => {
        if (!open) setQuestion(null);
      }}
    >
      <AlertDialogContent
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          getDefaultTerminalRuntimeRegistryIfInitialized()
            ?.get(sessionId)
            ?.focus();
        }}
      >
        <AlertDialogHeader>
          <AlertDialogTitle>{t("terminal.paste.title", { count })}</AlertDialogTitle>
          <AlertDialogDescription>
            {t("terminal.paste.description")}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <div className="overflow-hidden rounded-lg border border-border/80 bg-surface-sunken/70 px-3 py-2 font-mono text-xs leading-5">
          {lines.slice(0, SHOWN_LINES).map((line, index) => (
            <div key={index} className="truncate whitespace-pre" translate="no">
              {line || " "}
            </div>
          ))}
          {hidden > 0 ? (
            <div className="font-sans text-muted-foreground">
              {t("terminal.paste.more", { count: hidden })}
            </div>
          ) : null}
        </div>
        <AlertDialogFooter>
          <AlertDialogCancel>{t("common.actions.cancel")}</AlertDialogCancel>
          <AlertDialogAction
            onClick={() => {
              // Held down, it would run what is pasted.
              dropHeldKey({ key: "Enter", code: "" });
              pasteAnyway(question);
            }}
          >
            {t("terminal.paste.action")}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
