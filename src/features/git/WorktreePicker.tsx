import { CaretDownIcon, GitForkIcon } from "@/components/icons";
import { useTranslation } from "react-i18next";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import type { GitWorktree } from "@/lib/tauri/git";

/** A root is a path, and never this. */
const FOLLOW = "";

/** Says which worktree the panel is about, and lets the user choose it. */
export function WorktreePicker({
  worktrees,
  root,
  isPinned,
  disabled,
  onPin,
}: {
  worktrees: GitWorktree[];
  root: string | null;
  isPinned: boolean;
  disabled: boolean;
  /** Null to follow the terminal. */
  onPin: (root: string | null) => void;
}) {
  const { t } = useTranslation();
  const shown = worktrees.find((tree) => tree.root === root);
  if (!shown) return null;
  const name = (
    <>
      <GitForkIcon
        className="size-3.5 shrink-0 text-muted-foreground"
        aria-hidden
      />
      <span className="min-w-0 truncate font-medium text-foreground">
        {shown.name}
      </span>
    </>
  );
  // Otherwise nothing would lead back to the terminal.
  if (worktrees.length === 1 && !isPinned) {
    return (
      <div className="flex items-center gap-1.5 text-xs" title={shown.root}>
        {name}
      </div>
    );
  }

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild disabled={disabled}>
        <button
          type="button"
          className="flex h-8 w-full items-center gap-1.5 rounded-md border border-border/80 bg-background/60 px-2 text-left text-xs outline-none transition-colors hover:bg-accent/50 focus-visible:ring-2 focus-visible:ring-ring/35 disabled:opacity-50"
          aria-label={t("git.worktree", { name: shown.name })}
          title={shown.root}
        >
          {name}
          <span className="ml-auto shrink-0 pl-2 text-[11px] text-muted-foreground">
            {isPinned ? t("git.pinned") : t("git.followsTerminal")}
          </span>
          <CaretDownIcon
            className="size-3.5 shrink-0 text-muted-foreground"
            aria-hidden
          />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="start"
        className="max-h-80 w-(--radix-dropdown-menu-trigger-width)"
      >
        <DropdownMenuRadioGroup
          value={isPinned ? shown.root : FOLLOW}
          onValueChange={(value) => onPin(value === FOLLOW ? null : value)}
        >
          <DropdownMenuRadioItem value={FOLLOW} className="text-xs">
            {t("git.followTerminal")}
          </DropdownMenuRadioItem>
          <DropdownMenuSeparator />
          <DropdownMenuLabel className="text-[11px] font-normal text-muted-foreground">
            {t("git.pinWorktree")}
          </DropdownMenuLabel>
          {worktrees.map((tree) => (
            <DropdownMenuRadioItem
              key={tree.root}
              value={tree.root}
              title={tree.root}
              className="text-xs"
            >
              <span className="min-w-0">
                <span className="block truncate">{tree.name}</span>
                <span className="block truncate font-mono text-[11px] text-muted-foreground">
                  {tree.branch ?? t("git.detached")}
                </span>
              </span>
              {tree.isMain ? (
                <span className="ml-auto shrink-0 text-[11px] text-muted-foreground">
                  {t("git.mainWorktree")}
                </span>
              ) : null}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
