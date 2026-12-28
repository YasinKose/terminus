import {
  useCallback,
  useId,
  useLayoutEffect,
  useMemo,
  useState,
} from "react";
import { flushSync } from "react-dom";
import { useTranslation } from "react-i18next";
import { ToolbarIconButton } from "@/components/chrome/ToolbarIconButton";
import { SidebarSimpleIcon, TreeViewIcon, XIcon } from "@/components/icons";
import { Spinner } from "@/components/Spinner";
import { Button } from "@/components/ui/button";
import { useProjectStore } from "@/features/projects/projectStore";
import { useUiStore } from "@/features/ui/uiStore";
import type { ReadOnlyReason } from "@/lib/tauri/editor";
import { openFile as openInUsersEditor } from "@/lib/tauri/files";
import { cn } from "@/lib/utils/cn";
import { dropMenuKey } from "@/lib/utils/dropHeldKey";
import { whoHasKeyboard } from "@/lib/utils/keyboardPlace";
import { CodeEditor, languageOf } from "./CodeEditor";
import { CreateAgainDialog } from "./CreateAgainDialog";
import { hasTaken } from "./documents";
import { closeEditor } from "./editorActions";
import { EditorDivider } from "./EditorDivider";
import {
  absolutePath,
  areFilesClosing,
  fileName,
  hasNoText,
  readOnlyReason,
  tabOf,
  useEditorStore,
  type EditorTab,
} from "./editorStore";
import { EditorTabs } from "./EditorTabs";
import {
  focusArea,
  focusEditor,
  focusTree,
  noteShownArea,
  noteShownFile,
  noteVisit,
  passOnFrom,
  tabElementId,
} from "./focusCode";
import { OutsideBar } from "./OutsideBar";
import { saveTab } from "./saveTab";
import { placeName, usePlace } from "./treePlace";
import { TreePane, type TreeAt } from "./TreePane";
import { useOutsideChanges } from "./useOutsideChanges";
import { useRoom } from "./useRoom";

type EditorAreaProps = {
  projectId: string;
  /** The terminal whose worktree the tree shows. */
  sessionId: string | null;
};

/** Beside the terminals, or over them when there is no room for both. */
export function EditorArea({ projectId, sessionId }: EditorAreaProps) {
  const { t } = useTranslation();
  const panelId = useId();
  const allTabs = useEditorStore((s) => s.tabs);
  const tabs = useMemo(
    () => allTabs.filter((tab) => tab.projectId === projectId),
    [allTabs, projectId],
  );
  const selectedId = useEditorStore((s) => s.selected[projectId] ?? null);
  const selected = tabs.find((tab) => tab.id === selectedId) ?? null;
  const project = useProjectStore((s) =>
    s.projects.find(({ id }) => id === projectId),
  );
  const wantsTree = useEditorStore((s) => s.wantsTree);
  // Without a file, no code needs the room.
  const room = useRoom(wantsTree || !selected);
  const { covers, width, showsTree, hasTreeRoom } = room;
  /** Over the code, for want of room beside it. */
  const [isTreeOver, setTreeOver] = useState(false);
  if (isTreeOver && (hasTreeRoom || !selected)) setTreeOver(false);
  const treeAt: TreeAt | null = showsTree
    ? "beside"
    : !selected
      ? "alone"
      : isTreeOver
        ? "over"
        : null;

  // The terminal that the user looks at is behind it.
  const isHidden = useUiStore((s) => s.previewed !== null) && covers;
  const isClosing = useEditorStore((s) => areFilesClosing(projectId, s));
  useLayoutEffect(noteShownArea, [isClosing]);
  const place = usePlace(projectId, sessionId, !isHidden);
  useOutsideChanges(projectId, place, !isHidden && !isClosing);

  /** The code gets the keyboard, unless something else has it by now. */
  const leaveTree = () => {
    const who = whoHasKeyboard();
    const isFree = !who || who.matches("[data-editor], [data-editor-tree] *");
    flushSync(() => setTreeOver(false));
    if (isFree) focusEditor();
  };
  const toggleTree = () => {
    if (treeAt === "over") {
      leaveTree();
      return;
    }
    // Drawn at once: only what is there can get the keyboard.
    flushSync(() => {
      if (hasTreeRoom) useEditorStore.getState().setWantsTree(!wantsTree);
      else setTreeOver(true);
    });
    if (treeAt === null) focusTree();
  };
  const closeButton = (
    <ToolbarIconButton
      label={t("editor.close")}
      onKeyDown={dropMenuKey}
      onClick={closeEditor}
    >
      <XIcon className="size-4" aria-hidden />
    </ToolbarIconButton>
  );

  return (
    <section
      aria-label={t("editor.region")}
      data-editor
      // Has the keyboard when no code and no tree does.
      tabIndex={-1}
      className={cn(
        "z-10 flex min-h-0 bg-background -outline-offset-2",
        covers
          ? "absolute inset-y-0 left-0"
          : "relative shrink-0 border-l border-border/90",
        isHidden && "pointer-events-none invisible",
      )}
      // Up to the side panel, which lies over the terminals in a small window.
      style={{ width }}
      aria-hidden={isHidden || undefined}
      inert={isHidden || isClosing || undefined}
      onMouseDownCapture={noteVisit}
    >
      {covers ? null : (
        <EditorDivider
          width={width}
          minWidth={room.minWidth}
          maxWidth={room.maxWidth}
          currentWidth={room.currentWidth}
          onResize={room.setWidth}
          onDone={room.keepWidth}
        />
      )}
      {treeAt ? (
        <TreePane
          at={treeAt}
          place={place}
          name={place ? placeName(place.root, project) : ""}
          onLeave={leaveTree}
        >
          {treeAt === "alone" ? (
            closeButton
          ) : selected ? (
            <ToolbarIconButton
              label={t("editor.tree.hide")}
              onKeyDown={dropMenuKey}
              onClick={toggleTree}
            >
              <SidebarSimpleIcon className="size-4" aria-hidden />
            </ToolbarIconButton>
          ) : null}
        </TreePane>
      ) : null}
      {treeAt === "alone" ? null : (
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          <header className="flex h-11 shrink-0 items-center gap-1 border-b border-border/80 bg-chrome px-2.5">
            {selected ? (
              <ToolbarIconButton
                label={t(treeAt ? "editor.tree.hide" : "editor.tree.show")}
                pressed={treeAt !== null}
                // The keyboard goes from the tree to the code, or back.
                onMouseDown={(event) => event.preventDefault()}
                onKeyDown={dropMenuKey}
                onClick={toggleTree}
              >
                <TreeViewIcon className="size-4" aria-hidden />
              </ToolbarIconButton>
            ) : null}
            {tabs.length > 0 ? (
              <EditorTabs
                tabs={tabs}
                selectedId={selectedId}
                panelId={panelId}
                root={place?.root ?? null}
                project={project}
              />
            ) : (
              <div className="flex-1" />
            )}
            {closeButton}
          </header>
          {selected ? (
            <div
              role="tabpanel"
              id={panelId}
              aria-labelledby={tabElementId(selected.id)}
              className="flex min-h-0 flex-1 flex-col"
            >
              <TabContent tab={selected} />
            </div>
          ) : (
            <p className="m-auto max-w-[17rem] p-6 text-center text-xs leading-5 text-pretty text-muted-foreground">
              {t("editor.empty")}
            </p>
          )}
        </div>
      )}
    </section>
  );
}

function TabContent({ tab }: { tab: EditorTab }) {
  const { t } = useTranslation();
  const [place, setPlace] = useState("");
  const { id, path, phase, problem, outside, difference } = tab;
  const reason = readOnlyReason(tab);
  const canGoBack = hasTaken(id);
  // Without a text there is no code, but the way back to the own one starts there.
  const hasCode = phase === "ready" && (!hasNoText(reason) || canGoBack);
  /** The text of the user is all that is left of the text. */
  const isLeft = outside?.kind === "changed" && hasNoText(outside.readOnly);
  const isReadOnly = reason !== null || isLeft;
  const hasNoCode = !hasCode && phase !== "loading";
  useLayoutEffect(
    () =>
      hasNoCode ? noteShownFile({ tabId: id, focus: focusArea }) : undefined,
    [hasNoCode, id],
  );

  /** The deleted file about which the user is asked. */
  const [asked, setAsked] = useState<string | null>(null);
  const isDeleted = outside?.kind === "deleted";
  if (asked !== null && !(asked === id && isDeleted)) setAsked(null);
  const save = useCallback(() => {
    const now = tabOf(id);
    const isGone = now?.outside?.kind === "deleted" && !now.difference;
    if (isGone && !readOnlyReason(now)) setAsked(id);
    else void saveTab(id);
  }, [id]);
  const createAgain = () => {
    setAsked(null);
    void saveTab(id, { creates: true, saysAlways: true });
  };

  return (
    <>
      {outside || difference ? (
        <OutsideBar tab={tab} />
      ) : reason ? (
        <ReadOnlyNotice tab={tab} reason={reason} />
      ) : null}
      {asked ? (
        <CreateAgainDialog
          name={fileName(path)}
          onCreate={createAgain}
          onCancel={() => setAsked(null)}
        />
      ) : null}
      <div className="min-h-0 flex-1 bg-surface-sunken/45">
        {hasCode ? (
          <CodeEditor
            tabId={id}
            path={path}
            isReadOnly={isReadOnly}
            canGoBack={isReadOnly && !isLeft && canGoBack}
            difference={difference?.version ?? null}
            onPlace={setPlace}
            onSave={save}
          />
        ) : phase === "failed" ? (
          <ReadProblem tab={tab} problem={problem} />
        ) : phase === "loading" ? (
          <div role="status" className="grid h-full place-items-center">
            <Spinner />
            <span className="sr-only">
              {t("editor.loading", { name: fileName(path) })}
            </span>
          </div>
        ) : null}
      </div>
      <footer className="flex h-7 shrink-0 items-center gap-3 border-t border-border/70 bg-chrome px-3 font-mono text-[10px] whitespace-nowrap text-muted-foreground">
        <span className="min-w-0 flex-1 truncate" title={path} translate="no">
          {path}
        </span>
        {isReadOnly ? <span>{t("editor.readOnly.short")}</span> : null}
        <span translate="no">
          {languageOf(path)?.name ?? t("editor.plainText")}
        </span>
        {hasCode ? <span className="tabular-nums">{place}</span> : null}
      </footer>
    </>
  );
}

function ReadOnlyNotice({
  tab,
  reason,
}: {
  tab: EditorTab;
  reason: ReadOnlyReason;
}) {
  const { t } = useTranslation();
  return (
    <div className="flex shrink-0 items-center gap-2 border-b border-border/70 bg-surface-raised/30 px-3 py-1.5 text-[11px] leading-4 text-muted-foreground">
      <span className="min-w-0 flex-1">{t(`editor.readOnly.${reason}`)}</span>
      {/* Nothing is on the disk that could be opened. */}
      {reason === "deleted" || tab.stamp === null ? null : (
        <Button
          // It goes as soon as the file can be changed, or is gone.
          ref={passOnFrom}
          type="button"
          size="sm"
          variant="outline"
          className="h-6 shrink-0 px-2 text-[11px]"
          onClick={() => openInUsersEditor({ path: absolutePath(tab) })}
        >
          {t("editor.openInMyEditor")}
        </Button>
      )}
    </div>
  );
}

function ReadProblem({
  tab,
  problem,
}: {
  tab: EditorTab;
  problem: string | null;
}) {
  const { t } = useTranslation();
  const { projectId, root, path } = tab;
  return (
    <div className="flex h-full flex-col items-center justify-center p-6 text-center">
      <h3 className="text-sm font-semibold tracking-[-0.01em]">
        {t("editor.notRead", { name: fileName(path) })}
      </h3>
      <p className="mt-1.5 max-w-[17rem] text-xs leading-5 text-pretty text-muted-foreground">
        {problem}
      </p>
      <Button
        type="button"
        size="sm"
        variant="outline"
        className="mt-3 text-xs"
        onClick={() => {
          void useEditorStore.getState().openFile({ projectId, root }, path);
          // This button goes.
          focusEditor();
        }}
      >
        {t("common.actions.retry")}
      </Button>
    </div>
  );
}
