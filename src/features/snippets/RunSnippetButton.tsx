import { useRef } from "react";
import { useTranslation } from "react-i18next";
import { ToolbarIconButton } from "@/components/chrome/ToolbarIconButton";
import {
  CaretDownIcon,
  CursorTextIcon,
  PlayIcon,
  TerminalWindowIcon,
} from "@/components/icons";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { dropHeldKey } from "@/lib/utils/dropHeldKey";

export type RunSnippetButtonProps = {
  name: string;
  disabled: boolean;
  onRun: () => void;
  onWrite: () => void;
  /** Without it there is no place for a new terminal. */
  onRunInNew?: () => void;
};

/** Runs a snippet with one click; the arrow beside it has the other ways. */
export function RunSnippetButton({
  name,
  disabled,
  onRun,
  onWrite,
  onRunInNew,
}: RunSnippetButtonProps) {
  const { t } = useTranslation();
  const hasChosen = useRef(false);
  const choose = (action?: () => void) => () => {
    hasChosen.current = true;
    action?.();
  };

  return (
    <div className="flex shrink-0 items-center rounded-lg ring-1 ring-inset ring-border/60">
      <ToolbarIconButton
        label={t("snippets.runNamed", { name })}
        className="w-7 rounded-r-none"
        disabled={disabled}
        onClick={(event) => {
          // The second one of a double click would run it once more.
          if (event.detail < 2) onRun();
        }}
      >
        <PlayIcon className="size-3.5" aria-hidden />
      </ToolbarIconButton>
      <DropdownMenu
        onOpenChange={(open) => {
          if (open) hasChosen.current = false;
        }}
      >
        <DropdownMenuTrigger asChild>
          <ToolbarIconButton
            label={t("snippets.moreNamed", { name })}
            className="w-5 rounded-l-none border-l border-border/60"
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
          align="end"
          sideOffset={4}
          onCloseAutoFocus={(event) => {
            // The keyboard goes to the terminal then, not back to the arrow.
            if (hasChosen.current) event.preventDefault();
          }}
        >
          <DropdownMenuItem className="text-xs" onSelect={choose(onWrite)}>
            <CursorTextIcon aria-hidden />
            {t("snippets.onlyWrite")}
          </DropdownMenuItem>
          <DropdownMenuItem
            className="text-xs"
            disabled={!onRunInNew}
            onSelect={choose(onRunInNew)}
          >
            <TerminalWindowIcon aria-hidden />
            {t("snippets.runInNew")}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}
