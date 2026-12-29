import { useEffect, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuRadioGroup,
  ContextMenuRadioItem,
  ContextMenuSeparator,
  ContextMenuShortcut,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import { useSessionMemory } from "@/features/sessions/sessionMemory";
import { paneProfileLabel } from "@/features/profiles/profileModel";
import { useSettingsStore } from "@/features/settings/settingsStore";
import {
  formatChord,
  type ShortcutCommandId,
} from "@/features/settings/shortcutModel";
import { pasteClipboard } from "@/features/terminal/paste";
import {
  getDefaultTerminalRuntimeRegistryIfInitialized,
  type LinkTarget,
  type TerminalLook,
} from "@/features/terminal/runtime";
import { resolveSplitCwd } from "@/features/terminal/splitCwd";
import { useIsStopped } from "@/features/terminal/stopped";
import { useTerminalStore } from "@/features/terminal/terminalStore";
import { useUiStore } from "@/features/ui/uiStore";
import { useWorkspaceStore } from "@/features/workspaces/workspaceStore";
import { copyText } from "@/lib/tauri/clipboard";
import type { ProfileRecord } from "@/lib/tauri/contracts";
import {
  FOLDER_EDITORS,
  listEditors,
  openFile,
  openSessionFolder,
  type EditorId,
} from "@/lib/tauri/files";
import { openWebUrl } from "@/lib/tauri/links";
import { detectDesktopPlatform } from "@/platform/detection";

type Actions = {
  onSplit: (direction: "row" | "column") => void;
  onToggleFocus: () => void;
  onHide: () => void;
  onRename: () => void;
  onSelectProfile: (profileId: string | null) => void;
  /** Null for one that cannot be stopped. */
  onStop: (() => void) | null;
  onContinue: () => void;
  onClose: () => void;
};

export type PaneContextMenuProps = Actions & {
  children: ReactNode;
  sessionId: string;
  profiles: ProfileRecord[];
  selectedProfileId: string | null;
  /** It has no neighbours, so it cannot get larger. */
  isAlone: boolean;
  isEnlarged: boolean;
  /** What is chosen is about this terminal. */
  onOpen: () => void;
};

const runtimeOf = (sessionId: string) =>
  getDefaultTerminalRuntimeRegistryIfInitialized()?.get(sessionId);

export function PaneContextMenu({
  children,
  sessionId,
  onOpen,
  ...rest
}: PaneContextMenuProps) {
  /** As it was under the pointer; the menu itself takes the pointer away. */
  const [look, setLook] = useState<TerminalLook | null>(null);
  /** What opens next. While the menu is there, it keeps the keyboard. */
  const next = useRef<(() => void) | null>(null);

  return (
    <ContextMenu
      onOpenChange={(open) => {
        if (!open) return;
        next.current = null;
        setLook(runtimeOf(sessionId)?.look() ?? null);
        onOpen();
      }}
    >
      <ContextMenuTrigger asChild>{children}</ContextMenuTrigger>
      <ContextMenuContent
        className="min-w-56 data-[state=closed]:animate-none"
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          if (next.current) next.current();
          else runtimeOf(sessionId)?.focus();
        }}
      >
        <Items
          {...rest}
          sessionId={sessionId}
          look={look}
          leave={(action) => () => {
            next.current = action;
          }}
        />
      </ContextMenuContent>
    </ContextMenu>
  );
}

function Items({
  sessionId,
  look,
  leave,
  profiles,
  selectedProfileId,
  isAlone,
  isEnlarged,
  onSplit,
  onToggleFocus,
  onHide,
  onRename,
  onSelectProfile,
  onStop,
  onContinue,
  onClose,
}: Omit<PaneContextMenuProps, "children" | "onOpen"> & {
  look: TerminalLook | null;
  /** For what takes the keyboard to another place. */
  leave: (action: () => void) => () => void;
}) {
  const { t } = useTranslation();
  const platform = detectDesktopPlatform();
  const isMac = platform === "macos";
  const isRunning = useTerminalStore(
    (s) => s.sessions[sessionId]?.status === "running",
  );
  // Neither a shell nor what it showed is there.
  const isStopped = useIsStopped(sessionId);
  const isInfoShown = useUiStore((s) => s.shownInfo[sessionId] === true);
  const hasOtherWorkspaces = useWorkspaceStore((s) => s.workspaces.length > 1);
  // Without one, no issue of the user can be told from other words.
  const knowsJira = useSettingsStore((s) => s.jiraProjects !== null);
  const isLinked = useSessionMemory(
    (s) => s.entries[sessionId]?.jira !== undefined,
  );
  const ui = useUiStore.getState();

  return (
    <>
      {look?.link ? <LinkItems link={look.link} /> : null}
      <ContextMenuItem
        disabled={!look?.selection}
        onSelect={() => copyText(look?.selection ?? "")}
      >
        {t("panes.menu.copy")}
        {look?.usesMouse && !look.selection ? (
          <ContextMenuShortcut className="tracking-normal">
            {t("panes.menu.selectWith", { key: isMac ? "⌥" : "Shift" })}
          </ContextMenuShortcut>
        ) : (
          <ContextMenuShortcut>{isMac ? "⌘C" : "Ctrl+C"}</ContextMenuShortcut>
        )}
      </ContextMenuItem>
      <ContextMenuItem
        disabled={!isRunning}
        onSelect={() => void pasteClipboard(sessionId)}
      >
        {t("panes.menu.paste")}
        <ContextMenuShortcut>{isMac ? "⌘V" : "Ctrl+V"}</ContextMenuShortcut>
      </ContextMenuItem>
      <ContextMenuItem
        disabled={isStopped}
        onSelect={() => runtimeOf(sessionId)?.selectAll()}
      >
        {t("panes.menu.selectAll")}
      </ContextMenuItem>
      <ContextMenuSeparator />
      <ContextMenuItem
        disabled={isStopped}
        onSelect={leave(() => ui.openTerminalSearch(sessionId))}
      >
        {t("panes.menu.find")}
        <Shortcut id="findInTerminal" />
      </ContextMenuItem>
      <ContextMenuItem onSelect={() => ui.toggleInfo(sessionId)}>
        {t(isInfoShown ? "panes.menu.hideInfo" : "panes.menu.showInfo")}
      </ContextMenuItem>
      <ContextMenuItem onSelect={() => ui.setSidePanel("git")}>
        {t("panes.menu.git")}
      </ContextMenuItem>
      <FolderItems sessionId={sessionId} isStopped={isStopped} />
      <ContextMenuSeparator />
      <ContextMenuItem onSelect={leave(() => onSplit("row"))}>
        {t("panes.menu.splitRight")}
        <Shortcut id="splitHorizontal" />
      </ContextMenuItem>
      <ContextMenuItem onSelect={leave(() => onSplit("column"))}>
        {t("panes.menu.splitDown")}
        <Shortcut id="splitVertical" />
      </ContextMenuItem>
      {isAlone ? null : (
        <ContextMenuItem onSelect={onToggleFocus}>
          {t(isEnlarged ? "panes.menu.restoreSize" : "panes.menu.enlarge")}
          <Shortcut id="toggleFocus" />
        </ContextMenuItem>
      )}
      <ContextMenuItem onSelect={leave(onHide)}>
        {t("panes.menu.hide")}
        <Shortcut id="hidePane" />
      </ContextMenuItem>
      {hasOtherWorkspaces ? (
        <ContextMenuItem onSelect={leave(() => ui.setMoving(sessionId))}>
          {t("panes.menu.move")}
        </ContextMenuItem>
      ) : null}
      <ContextMenuSeparator />
      <ContextMenuItem onSelect={leave(onRename)}>
        {t("panes.menu.rename")}
      </ContextMenuItem>
      {knowsJira ? (
        <ContextMenuItem onSelect={leave(() => ui.setLinking({ sessionId }))}>
          {t(isLinked ? "panes.menu.linkOther" : "panes.menu.linkIssue")}
        </ContextMenuItem>
      ) : null}
      {profiles.length > 0 ? (
        <ContextMenuSub>
          <ContextMenuSubTrigger>{t("panes.menu.profile")}</ContextMenuSubTrigger>
          <ContextMenuSubContent className="min-w-48">
            <ContextMenuRadioGroup value={selectedProfileId ?? ""}>
              <ContextMenuRadioItem
                value=""
                onSelect={() => onSelectProfile(null)}
              >
                {t("panes.menu.globalDefault", {
                  name: paneProfileLabel(
                    null,
                    profiles,
                    t("settings.profiles.systemShell"),
                  ),
                })}
              </ContextMenuRadioItem>
              {profiles.map((profile) => (
                <ContextMenuRadioItem
                  key={profile.id}
                  value={profile.id}
                  onSelect={() => onSelectProfile(profile.id)}
                >
                  {profile.name}
                </ContextMenuRadioItem>
              ))}
            </ContextMenuRadioGroup>
          </ContextMenuSubContent>
        </ContextMenuSub>
      ) : null}
      <ContextMenuSeparator />
      {isStopped ? (
        <ContextMenuItem onSelect={leave(onContinue)}>
          {t("panes.menu.continue")}
        </ContextMenuItem>
      ) : onStop ? (
        <ContextMenuItem onSelect={leave(onStop)}>
          {t("panes.menu.stop")}
        </ContextMenuItem>
      ) : null}
      <ContextMenuItem variant="destructive" onSelect={leave(onClose)}>
        {t("panes.menu.close")}
        <Shortcut id="closePane" />
      </ContextMenuItem>
    </>
  );
}

function LinkItems({ link }: { link: LinkTarget }) {
  const { t } = useTranslation();
  const isFile = link.kind === "file";
  return (
    <>
      <ContextMenuItem
        onSelect={() =>
          link.kind === "file" ? openFile(link.place) : openWebUrl(link.url)
        }
      >
        {t(isFile ? "panes.menu.openFile" : "panes.menu.openLink")}
      </ContextMenuItem>
      <ContextMenuItem
        onSelect={() =>
          copyText(link.kind === "file" ? link.place.path : link.url)
        }
      >
        {t(isFile ? "panes.menu.copyFilePath" : "panes.menu.copyLink")}
      </ContextMenuItem>
      <ContextMenuSeparator />
    </>
  );
}

function FolderItems({
  sessionId,
  isStopped,
}: {
  sessionId: string;
  isStopped: boolean;
}) {
  const { t } = useTranslation();
  const platform = detectDesktopPlatform();
  const chosen = useSettingsStore((s) => s.editor);
  const [editors, setEditors] = useState<EditorId[]>([]);
  useEffect(() => {
    let left = false;
    listEditors()
      .then((found) => {
        if (!left) setEditors(found);
      })
      .catch((error) => console.warn("could not list the editors", error));
    return () => {
      left = true;
    };
  }, []);
  // The first one is used until the user chooses, as Rust does.
  const editor = chosen && editors.includes(chosen) ? chosen : editors[0];

  return (
    <ContextMenuSub>
      <ContextMenuSubTrigger>{t("panes.menu.folder")}</ContextMenuSubTrigger>
      <ContextMenuSubContent className="min-w-48">
        <ContextMenuItem
          onSelect={() => {
            void resolveSplitCwd(sessionId).then((folder) => {
              if (folder) copyText(folder);
            });
          }}
        >
          {t("panes.menu.copyPath")}
        </ContextMenuItem>
        {/* Only a shell can say where it is. */}
        <ContextMenuItem
          disabled={isStopped}
          onSelect={() => openSessionFolder(sessionId, false)}
        >
          {t(`panes.menu.showFolder.${platform === "unknown" ? "linux" : platform}`)}
        </ContextMenuItem>
        {editor && FOLDER_EDITORS.includes(editor) ? (
          <ContextMenuItem
            disabled={isStopped}
            onSelect={() => openSessionFolder(sessionId, true)}
          >
            {t("panes.menu.openInEditor")}
          </ContextMenuItem>
        ) : null}
      </ContextMenuSubContent>
    </ContextMenuSub>
  );
}

/** The keys that the user has chosen for it, if any. */
function Shortcut({ id }: { id: ShortcutCommandId }) {
  const chord = useSettingsStore((s) => s.shortcuts[id]);
  if (!chord?.key) return null;
  return (
    <ContextMenuShortcut>
      {formatChord(chord, detectDesktopPlatform())}
    </ContextMenuShortcut>
  );
}
