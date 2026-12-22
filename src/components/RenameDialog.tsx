import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

export type RenameDialogProps = {
  title: string;
  description: string;
  label: string;
  initialName: string;
  onSubmit: (name: string) => void;
  onClose: () => void;
};

/** Mounted while open, so every use starts with the current name. */
export function RenameDialog({
  title,
  description,
  label,
  initialName,
  onSubmit,
  onClose,
}: RenameDialogProps) {
  const { t } = useTranslation();
  const inputId = useId();
  const [value, setValue] = useState(initialName);
  const name = value.trim();

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        <form
          className="space-y-5"
          onSubmit={(event) => {
            event.preventDefault();
            if (!name) return;
            if (name !== initialName) onSubmit(name);
            onClose();
          }}
        >
          <div className="space-y-1.5">
            <Label htmlFor={inputId}>{label}</Label>
            <Input
              id={inputId}
              value={value}
              autoComplete="off"
              onChange={(event) => setValue(event.target.value)}
              autoFocus
            />
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              {t("common.actions.cancel")}
            </Button>
            <Button type="submit" disabled={!name}>
              {t("common.actions.save")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
