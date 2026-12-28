import { useRef } from "react";
import {
  CaretRightIcon,
  CodeIcon,
  CommandIcon,
  DotsThreeIcon,
  DownloadSimpleIcon,
  FileCodeIcon,
  GearIcon,
  GitBranchIcon,
  SidebarSimpleIcon,
  SquareSplitHorizontalIcon,
  SquareSplitVerticalIcon,
  StackIcon,
  TerminalIcon,
  TicketIcon,
} from "@/components/icons";
import { ToolbarIconButton } from "@/components/chrome/ToolbarIconButton";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { toggleEditor } from "@/features/editor/editorActions";
import { useEditorStore } from "@/features/editor/editorStore";
import {
  ProfileChoiceMenu,
  useNewTerminalChoices,
} from "@/features/profiles/ProfileChoiceMenu";
import { useSettingsStore } from "@/features/settings/settingsStore";
import {
  formatChord,
  type ShortcutMap,
} from "@/features/settings/shortcutModel";
import { useUpdateStore } from "@/features/updates/updateStore";
import { useTerminalCover, useUiStore } from "@/features/ui/uiStore";
import {
  detectDesktopPlatform,
  isAppleDesktop,
} from "@/platform/detection";
import { cn } from "@/lib/utils/cn";
import { dropMenuKey } from "@/lib/utils/dropHeldKey";
import { useTranslation } from "react-i18next";

export type TitlebarProps = {
  onOpenSettings?: () => void;
  onOpenPalette?: () => void;
  projectName?: string | null;
  workspaceName?: string | null;
  /** Without a profile, the default one. */
  onNewTerminal?: (profileId?: string | null) => void;
  onSplitHorizontal?: () => void;
  onSplitVertical?: () => void;
  workspaceActionsDisabled?: boolean;
};

function chordLabel(shortcuts: ShortcutMap, id: keyof ShortcutMap): string {
  return formatChord(shortcuts[id], detectDesktopPlatform());
}

export function Titlebar({
  onOpenSettings,
  onOpenPalette,
  projectName,
  workspaceName,
  onNewTerminal,
  onSplitHorizontal,
  onSplitVertical,
  workspaceActionsDisabled = false,
}: TitlebarProps) {
  const { t } = useTranslation();
  const toggleSidebar = useUiStore((s) => s.toggleSidebar);
  const sidebarCollapsed = useUiStore((s) => s.sidebarCollapsed);
  const jiraOpen = useUiStore((s) => s.jira !== null);
  const isInJira = useTerminalCover() === "jira";
  const jiraLabel = jiraOpen ? t("titlebar.hideJira") : t("titlebar.showJira");
  // Behind Jira nobody sees them, and their buttons bring them in sight.
  const sidePanel = useUiStore((s) => (s.jira ? null : s.sidePanel));
  const editorOpen = useEditorStore((s) => s.isOpen) && !jiraOpen;
  const editorLabel = editorOpen ? t("editor.hide") : t("editor.show");
  const toggleGitPanel = useUiStore((s) => s.toggleGitPanel);
  const toggleSnippetsPanel = useUiStore((s) => s.toggleSnippetsPanel);
  const toggleJira = useUiStore((s) => s.toggleJira);
  const toggleTmuxPanel = useUiStore((s) => s.toggleTmuxPanel);
  const setSettingsOpen = useSettingsStore((s) => s.setSettingsOpen);
  const shortcuts = useSettingsStore((s) => s.shortcuts);
  const terminalChoices = useNewTerminalChoices();
  const movesKeyboard = useRef(false);
  const openWith = (open: () => void) => {
    movesKeyboard.current = true;
    open();
  };
  const updateVersion = useUpdateStore((s) => s.update?.version);
  const setUpdateDialogOpen = useUpdateStore((s) => s.setDialogOpen);

  const handleSettings = () => {
    if (onOpenSettings) {
      onOpenSettings();
      return;
    }
    setSettingsOpen(true);
  };

  return (
    <header
      className="flex h-11 shrink-0 items-center border-b border-border/90 bg-chrome text-sm shadow-[0_1px_0_rgb(255_255_255/0.025)_inset]"
      data-tauri-drag-region
    >
      <div
        className={cn(
          "shrink-0",
          isAppleDesktop() ? "w-[78px]" : "w-2",
        )}
        aria-hidden
        data-tauri-drag-region
        data-traffic-light-inset
      />
      <div className="flex items-center gap-0.5 pl-1" data-no-drag>
        <ToolbarIconButton
          label={
            sidebarCollapsed
              ? t("titlebar.showSidebar")
              : t("titlebar.hideSidebar")
          }
          shortcut={chordLabel(shortcuts, "toggleSidebar")}
          pressed={!sidebarCollapsed}
          onClick={toggleSidebar}
          data-testid="titlebar-toggle-sidebar"
        >
          <SidebarSimpleIcon aria-hidden className="size-4" />
        </ToolbarIconButton>
      </div>
      <div
        className="mx-2 h-4 w-px bg-border/80"
        aria-hidden
        data-tauri-drag-region
      />
      <div
        className="flex min-w-0 items-center gap-1.5 text-muted-foreground"
        data-tauri-drag-region
      >
        {isInJira ? (
          <span
            className="truncate text-xs font-medium text-foreground"
            data-testid="titlebar-context"
            data-tauri-drag-region
          >
            {t("jira.view.label")}
          </span>
        ) : projectName ? (
          <div
            className="flex min-w-0 items-center gap-1.5 text-xs"
            data-testid="titlebar-context"
            aria-label={t("titlebar.activeContext", {
              project: projectName,
              workspace: workspaceName ?? "",
            })}
            data-tauri-drag-region
          >
            <span
              className="max-w-40 truncate font-medium text-foreground"
              data-tauri-drag-region
            >
              {projectName}
            </span>
            {workspaceName ? (
              <>
                <CaretRightIcon
                  aria-hidden
                  className="size-3 shrink-0 text-muted-foreground/70"
                />
                <span
                  className="max-w-48 truncate text-muted-foreground"
                  data-tauri-drag-region
                >
                  {workspaceName}
                </span>
              </>
            ) : null}
          </div>
        ) : (
          <span className="text-[10px] font-semibold tracking-[0.16em]">
            TERMINUS
          </span>
        )}
      </div>
      <div className="flex-1" data-tauri-drag-region />
      <div className="flex items-center gap-1 pr-2" data-no-drag>
        {updateVersion ? (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="text-primary"
            onClick={() => setUpdateDialogOpen(true)}
            data-testid="titlebar-update"
          >
            <DownloadSimpleIcon aria-hidden className="size-3.5" />
            {t("updates.titlebar", { version: updateVersion })}
          </Button>
        ) : null}
        <div className="hidden items-center gap-1 min-[800px]:flex">
          {onNewTerminal || onSplitHorizontal || onSplitVertical ? (
            <>
              <div
                className="flex items-center gap-0.5"
                role="toolbar"
                aria-label={t("workspaces.actions")}
                data-testid="workspace-action-toolbar"
              >
                {onNewTerminal ? (
                  <div className="flex items-center">
                    <ToolbarIconButton
                      label={t("commands.newTerminal")}
                      shortcut={chordLabel(shortcuts, "newTerminal")}
                      onClick={() => onNewTerminal()}
                      disabled={workspaceActionsDisabled}
                      data-testid="workspace-action-new-terminal"
                    >
                      <TerminalIcon aria-hidden className="size-4" />
                    </ToolbarIconButton>
                    <ProfileChoiceMenu
                      onChoose={onNewTerminal}
                      disabled={workspaceActionsDisabled}
                    />
                  </div>
                ) : null}
                {onSplitHorizontal ? (
                  <ToolbarIconButton
                    label={t("commands.splitHorizontal")}
                    shortcut={chordLabel(shortcuts, "splitHorizontal")}
                    onClick={onSplitHorizontal}
                    disabled={workspaceActionsDisabled}
                    data-testid="workspace-action-split-h"
                  >
                    <SquareSplitHorizontalIcon
                      aria-hidden
                      className="size-4"
                    />
                  </ToolbarIconButton>
                ) : null}
                {onSplitVertical ? (
                  <ToolbarIconButton
                    label={t("commands.splitVertical")}
                    shortcut={chordLabel(shortcuts, "splitVertical")}
                    onClick={onSplitVertical}
                    disabled={workspaceActionsDisabled}
                    data-testid="workspace-action-split-v"
                  >
                    <SquareSplitVerticalIcon
                      aria-hidden
                      className="size-4"
                    />
                  </ToolbarIconButton>
                ) : null}
              </div>
              <div className="mx-1 h-4 w-px bg-border/80" aria-hidden />
            </>
          ) : null}
          <ToolbarIconButton
            label={editorLabel}
            shortcut={chordLabel(shortcuts, "toggleEditor")}
            pressed={editorOpen}
            // Code or terminal get the keyboard while the key is still down.
            onKeyDown={dropMenuKey}
            onClick={toggleEditor}
            data-testid="titlebar-editor"
          >
            <CodeIcon aria-hidden className="size-4" />
          </ToolbarIconButton>
          <ToolbarIconButton
            label={
              sidePanel === "git"
                ? t("titlebar.hideGit")
                : t("titlebar.showGit")
            }
            pressed={sidePanel === "git"}
            onClick={toggleGitPanel}
            data-testid="titlebar-git-panel"
          >
            <GitBranchIcon aria-hidden className="size-4" />
          </ToolbarIconButton>
          <ToolbarIconButton
            label={
              sidePanel === "snippets"
                ? t("titlebar.hideSnippets")
                : t("titlebar.showSnippets")
            }
            pressed={sidePanel === "snippets"}
            onClick={toggleSnippetsPanel}
            data-testid="titlebar-snippets-panel"
          >
            <FileCodeIcon aria-hidden className="size-4" />
          </ToolbarIconButton>
          <ToolbarIconButton
            label={jiraLabel}
            shortcut={chordLabel(shortcuts, "toggleJira")}
            pressed={jiraOpen}
            // The code or terminal behind Jira gets the keyboard back later, but
            // only when a click has not taken it away before Jira is there.
            onMouseDown={(event) => event.preventDefault()}
            onKeyDown={dropMenuKey}
            onClick={toggleJira}
            data-testid="titlebar-jira"
          >
            <TicketIcon aria-hidden className="size-4" />
          </ToolbarIconButton>
          <ToolbarIconButton
            label={
              sidePanel === "tmux"
                ? t("titlebar.hideTmux")
                : t("titlebar.showTmux")
            }
            pressed={sidePanel === "tmux"}
            onClick={toggleTmuxPanel}
            data-testid="titlebar-tmux-panel"
          >
            <StackIcon aria-hidden className="size-4" />
          </ToolbarIconButton>
          <ToolbarIconButton
            label={t("titlebar.commandPalette")}
            shortcut={chordLabel(shortcuts, "commandPalette")}
            onClick={() => onOpenPalette?.()}
            data-testid="titlebar-command-palette"
            disabled={!onOpenPalette}
          >
            <CommandIcon aria-hidden className="size-4" />
          </ToolbarIconButton>
          <ToolbarIconButton
            label={t("titlebar.settings")}
            shortcut={chordLabel(shortcuts, "openSettings")}
            onClick={handleSettings}
            data-testid="titlebar-settings"
          >
            <GearIcon aria-hidden className="size-4" />
          </ToolbarIconButton>
        </div>

        <DropdownMenu
          onOpenChange={(open) => {
            if (open) movesKeyboard.current = false;
          }}
        >
          <DropdownMenuTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              className="min-[800px]:hidden"
              aria-label={t("titlebar.moreActions")}
              data-testid="titlebar-overflow-menu"
              onKeyDown={dropMenuKey}
            >
              <DotsThreeIcon aria-hidden className="size-4" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent
            align="end"
            sideOffset={5}
            className="max-w-80 min-w-52"
            onKeyDown={dropMenuKey}
            onCloseAutoFocus={(event) => {
              // It goes to the code or to a terminal then, not to the button.
              if (movesKeyboard.current) event.preventDefault();
            }}
          >
            {onNewTerminal ? (
              <DropdownMenuItem
                disabled={workspaceActionsDisabled}
                onSelect={() => openWith(onNewTerminal)}
              >
                <TerminalIcon aria-hidden />
                {t("commands.newTerminal")}
              </DropdownMenuItem>
            ) : null}
            {onNewTerminal
              ? terminalChoices.map(({ profileId, name }) => (
                  <DropdownMenuItem
                    key={profileId ?? ""}
                    inset
                    disabled={workspaceActionsDisabled}
                    onSelect={() => openWith(() => onNewTerminal(profileId))}
                  >
                    <span className="min-w-0 truncate">
                      {t("commands.newTerminalWith", { name })}
                    </span>
                  </DropdownMenuItem>
                ))
              : null}
            {onSplitHorizontal ? (
              <DropdownMenuItem
                disabled={workspaceActionsDisabled}
                onSelect={() => openWith(onSplitHorizontal)}
              >
                <SquareSplitHorizontalIcon aria-hidden />
                {t("commands.splitHorizontal")}
              </DropdownMenuItem>
            ) : null}
            {onSplitVertical ? (
              <DropdownMenuItem
                disabled={workspaceActionsDisabled}
                onSelect={() => openWith(onSplitVertical)}
              >
                <SquareSplitVerticalIcon aria-hidden />
                {t("commands.splitVertical")}
              </DropdownMenuItem>
            ) : null}
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={() => openWith(toggleEditor)}>
              <CodeIcon aria-hidden />
              {editorLabel}
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={toggleGitPanel}>
              <GitBranchIcon aria-hidden />
              {sidePanel === "git"
                ? t("titlebar.hideGit")
                : t("titlebar.showGit")}
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={toggleSnippetsPanel}>
              <FileCodeIcon aria-hidden />
              {sidePanel === "snippets"
                ? t("titlebar.hideSnippets")
                : t("titlebar.showSnippets")}
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => openWith(toggleJira)}>
              <TicketIcon aria-hidden />
              {jiraLabel}
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={toggleTmuxPanel}>
              <StackIcon aria-hidden />
              {sidePanel === "tmux"
                ? t("titlebar.hideTmux")
                : t("titlebar.showTmux")}
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              disabled={!onOpenPalette}
              onSelect={() => onOpenPalette?.()}
            >
              <CommandIcon aria-hidden />
              {t("titlebar.commandPalette")}
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={handleSettings}>
              <GearIcon aria-hidden />
              {t("titlebar.settings")}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </header>
  );
}
