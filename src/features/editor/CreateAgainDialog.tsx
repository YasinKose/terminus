import { useRef } from "react";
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
import { oneAnswerPerKey } from "@/lib/utils/dropHeldKey";

type CreateAgainDialogProps = {
  name: string;
  onCreate: () => void;
  onCancel: () => void;
};

/** Asks before Save creates a file that somebody else has deleted. */
export function CreateAgainDialog({
  name,
  onCreate,
  onCancel,
}: CreateAgainDialogProps) {
  const { t } = useTranslation();
  const createRef = useRef<HTMLButtonElement>(null);
  return (
    <AlertDialog open onOpenChange={(open) => !open && onCancel()}>
      <AlertDialogContent
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          createRef.current?.focus();
        }}
        {...oneAnswerPerKey}
      >
        <AlertDialogHeader>
          <AlertDialogTitle className="min-w-0 break-words">
            {t("editor.createAgain.title", { name })}
          </AlertDialogTitle>
          <AlertDialogDescription>
            {t("editor.createAgain.description")}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>{t("common.actions.cancel")}</AlertDialogCancel>
          <Button ref={createRef} onClick={onCreate}>
            {t("editor.createAgain.create")}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
