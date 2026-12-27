import { useEffect, type KeyboardEvent } from "react";
import { useTranslation } from "react-i18next";
import { CircleIcon, WarningIcon, XIcon } from "@/components/icons";
import type { ProjectRecord } from "@/lib/tauri/contracts";
import { cn } from "@/lib/utils/cn";
import { closeTab, closeTabInRow } from "./editorActions";
import {
  absolutePath,
  diskName,
  fileName,
  hasUnsavedText,
  useEditorStore,
  type EditorTab,
} from "./editorStore";
import { focusEditor, focusTab, tabElementId } from "./focusCode";
import { placeName } from "./treePlace";

type EditorTabsProps = {
  tabs: EditorTab[];
  selectedId: string | null;
  /** Element with what the chosen tab shows. */
  panelId: string;
  /** What the tree shows. Tabs of another worktree say where they are from. */
  root: string | null;
  project: ProjectRecord | undefined;
};

export function EditorTabs({
  tabs,
  selectedId,
  panelId,
  root,
  project,
}: EditorTabsProps) {
  const { t } = useTranslation();
  const selectTab = useEditorStore((s) => s.selectTab);

  useEffect(() => {
    if (!selectedId) return;
    document
      .getElementById(tabElementId(selectedId))
      ?.parentElement?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  }, [selectedId]);

  const onKeyDown = (event: KeyboardEvent, tab: EditorTab) => {
    const index = tabs.indexOf(tab);
    if (event.key === "Delete") {
      event.preventDefault();
      // Held down it would close one after the other.
      if (!event.repeat) closeTabInRow(tab.id);
      return;
    }
    const next = {
      ArrowLeft: tabs.at(index - 1),
      ArrowRight: tabs[(index + 1) % tabs.length],
      Home: tabs[0],
      End: tabs.at(-1),
    }[event.key];
    if (!next) return;
    event.preventDefault();
    selectTab(next.id);
    focusTab(next.id);
  };

  return (
    <div
      role="tablist"
      aria-label={t("editor.tabs")}
      className="flex min-w-0 flex-1 items-center gap-0.5 overflow-x-auto overscroll-contain [scrollbar-width:none]"
    >
      {tabs.map((tab) => {
        const name = fileName(tab.path);
        const isSelected = tab.id === selectedId;
        const isUnsaved = hasUnsavedText(tab);
        // The chosen one has its bar.
        const outside = isSelected ? null : tab.outside;
        const isElsewhere =
          root !== null && diskName(tab.root) !== diskName(root);
        return (
          <div
            key={tab.id}
            role="presentation"
            className={cn(
              "group/tab flex h-7 shrink-0 items-center rounded-md pr-1 text-xs transition-colors duration-150",
              isSelected
                ? "bg-accent text-foreground"
                : "text-muted-foreground hover:bg-accent/60 hover:text-foreground",
            )}
          >
            <button
              type="button"
              role="tab"
              id={tabElementId(tab.id)}
              aria-selected={isSelected}
              aria-controls={isSelected ? panelId : undefined}
              tabIndex={isSelected ? 0 : -1}
              title={isElsewhere ? absolutePath(tab) : tab.path}
              className="flex h-full max-w-48 items-center rounded-md pr-1 pl-2.5 outline-none focus-visible:ring-2 focus-visible:ring-ring/60 focus-visible:ring-inset"
              // Each browser would move the keyboard in its own way.
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => {
                selectTab(tab.id);
                focusEditor();
              }}
              onKeyDown={(event) => onKeyDown(event, tab)}
            >
              <span className="truncate" translate="no">
                {name}
              </span>
              {isElsewhere ? (
                <>
                  <span className="sr-only">, </span>
                  <span
                    className="ml-1.5 max-w-20 shrink-0 truncate text-[10px] text-muted-foreground"
                    translate="no"
                  >
                    {placeName(tab.root, project)}
                  </span>
                </>
              ) : null}
              {isUnsaved ? (
                <span className="sr-only">, {t("editor.unsaved")}</span>
              ) : null}
              {outside ? (
                <>
                  <WarningIcon
                    weight="fill"
                    className="ml-1.5 size-3 shrink-0 text-status-warning"
                    aria-hidden
                  />
                  <span className="sr-only">
                    , {t(`editor.outside.tab.${outside.kind}`)}
                  </span>
                </>
              ) : null}
            </button>
            <button
              type="button"
              tabIndex={-1}
              aria-label={t("editor.closeTab", { name })}
              className={cn(
                "group/close grid size-5 shrink-0 place-items-center rounded text-muted-foreground transition-[opacity,background-color,color] duration-150 hover:bg-background/60 hover:text-foreground",
                !isSelected &&
                  !isUnsaved &&
                  "opacity-0 group-focus-within/tab:opacity-100 group-hover/tab:opacity-100",
              )}
              // The code keeps the keyboard.
              onMouseDown={(event) => event.preventDefault()}
              onClick={(event) => closeTab(tab.id, event.currentTarget)}
            >
              {isUnsaved ? (
                <CircleIcon
                  weight="fill"
                  className="size-2 text-foreground group-hover/close:hidden"
                  aria-hidden
                />
              ) : null}
              <XIcon
                className={cn(
                  "size-3",
                  isUnsaved && "hidden group-hover/close:block",
                )}
                aria-hidden
              />
            </button>
          </div>
        );
      })}
    </div>
  );
}
