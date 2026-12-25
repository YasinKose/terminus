import { useMemo, useRef } from "react";
import { useTranslation } from "react-i18next";
import { ToolbarIconButton } from "@/components/chrome/ToolbarIconButton";
import { CaretDownIcon, CheckIcon } from "@/components/icons";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { dropHeldKey } from "@/lib/utils/dropHeldKey";
import { cn } from "@/lib/utils/cn";
import { newTerminalChoices, type TerminalChoice } from "./profileModel";
import { useProfileStore } from "./profileStore";

/** What a new terminal can be opened with. Empty while there is no choice. */
export function useNewTerminalChoices(): TerminalChoice[] {
  const { t } = useTranslation();
  const profiles = useProfileStore((s) => s.profiles);
  return useMemo(
    () => newTerminalChoices(profiles, t("settings.profiles.systemShell")),
    [profiles, t],
  );
}

export type ProfileChoiceMenuProps = {
  onChoose: (profileId: string | null) => void;
  disabled?: boolean;
  className?: string;
};

/** The arrow beside a "new terminal" button, once there are several profiles. */
export function ProfileChoiceMenu({
  onChoose,
  disabled,
  className,
}: ProfileChoiceMenuProps) {
  const { t } = useTranslation();
  const choices = useNewTerminalChoices();
  const hasChosen = useRef(false);
  if (choices.length === 0) return null;

  return (
    <DropdownMenu
      onOpenChange={(open) => {
        if (open) hasChosen.current = false;
      }}
    >
      <DropdownMenuTrigger asChild>
        <ToolbarIconButton
          label={t("commands.newTerminalOther")}
          className={cn("w-5", className)}
          disabled={disabled}
          onKeyDown={({ key, code }) => {
            // Held down it would choose the first entry of the open menu.
            if (key === "Enter" || key === " ") dropHeldKey({ key, code });
          }}
        >
          <CaretDownIcon className="size-2.5" aria-hidden />
        </ToolbarIconButton>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="start"
        sideOffset={4}
        className="max-w-72 min-w-44"
        onCloseAutoFocus={(event) => {
          // The keyboard goes to the new terminal then, not back to the arrow.
          if (hasChosen.current) event.preventDefault();
        }}
      >
        {choices.map(({ profileId, name, isDefault }) => (
          <DropdownMenuItem
            key={profileId ?? ""}
            className="text-xs"
            onSelect={() => {
              hasChosen.current = true;
              onChoose(profileId);
            }}
          >
            <span className="min-w-0 flex-1 truncate">{name}</span>
            {isDefault ? (
              <CheckIcon
                role="img"
                aria-label={t("settings.profiles.defaultProfile")}
                className="size-3.5 text-primary"
              />
            ) : null}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
