import {
  memo,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type FocusEvent,
  type KeyboardEvent,
  type MouseEvent,
} from "react";
import { useTranslation } from "react-i18next";
import { CaretRightIcon, CircleIcon } from "@/components/icons";
import {
  STATUS_LOOK,
  STATUS_TEXT,
  type FileStatus,
} from "@/features/git/fileStatus";
import { useProjectStore } from "@/features/projects/projectStore";
import type { EditorPlace } from "@/lib/tauri/editor";
import { cn } from "@/lib/utils/cn";
import { whoLostKeyboard } from "@/lib/utils/keyboardPlace";
import {
  areFilesClosing,
  diskName,
  tabOf,
  useEditorStore,
} from "./editorStore";
import { focusEditor, noteShownTree, passOnFrom } from "./focusCode";
import { placeName } from "./treePlace";
import {
  nearestRow,
  rowsOf,
  typedRow,
  type EntryRow,
  type TreeRow,
} from "./treeRows";
import { INSIDE, markOf, useTreeStore } from "./treeStore";

/** The `h-6` of a row. */
const ROW_HEIGHT = 24;
const INDENT = 12;
/** Deeper ones stand below each other, or nothing of their names was left. */
const MAX_INDENTS = 9;
/** After this time, letters begin a new word. */
const TYPING_MS = 1000;

const indentOf = (level: number) => ({
  paddingLeft: 6 + Math.min(level - 1, MAX_INDENTS) * INDENT,
});

const isStatus = (mark: string): mark is FileStatus =>
  Object.hasOwn(STATUS_LOOK, mark);

/**
 * The files of a place. All rows are drawn, one below the other and not in each
 * other, but only those in sight are laid out.
 */
export function FileTree({
  place,
  onChoose,
}: {
  place: EditorPlace;
  /** Decides who gets the keyboard, instead of a click or Enter. */
  onChoose?: () => void;
}) {
  const { t } = useTranslation();
  const noteId = useId();
  const treeRef = useRef<HTMLDivElement>(null);
  const project = useProjectStore((s) =>
    s.projects.find(({ id }) => id === place.projectId),
  );
  const folders = useTreeStore((s) => s.folders);
  const opened = useTreeStore((s) => s.opened);
  const problems = useTreeStore((s) => s.problems);
  const marks = useTreeStore((s) => s.marks);
  const isClosing = useEditorStore((s) => areFilesClosing(place.projectId, s));
  const root = diskName(place.root);
  /** The Git panel can have opened it with its name written another way. */
  const chosen = useEditorStore((s) => {
    const id = s.selected[place.projectId];
    const tab = s.tabs.find((one) => one.id === id);
    return tab && diskName(tab.root) === root ? diskName(tab.path) : null;
  });

  const rows = useMemo(
    () => rowsOf({ folders, opened, problems }),
    [folders, opened, problems],
  );
  /** Id of the note about a folder. */
  const notes = useMemo(() => {
    const ids = new Map<string, string>();
    for (const { kind, path } of rows) {
      if (kind !== "entry") ids.set(path, `${noteId}-${ids.size}`);
    }
    return ids;
  }, [rows, noteId]);

  // The one row that Tab goes to. When it is gone, the one above it.
  const [stop, setStop] = useState(() => ({
    path: nearestRow([], rows, null),
    rows,
  }));
  if (stop.rows !== rows) {
    setStop({ path: nearestRow(stop.rows, rows, stop.path), rows });
  }

  const elementOf = (path: string | null) => {
    const index = rows.findIndex(
      (row) => row.kind === "entry" && row.path === path,
    );
    return treeRef.current?.children[index] as HTMLElement | undefined;
  };
  const rowAt = (target: EventTarget): EntryRow | null => {
    if (!(target instanceof Element)) return null;
    const element = target.closest<HTMLElement>("[data-path]");
    const path = element?.dataset.path;
    const row = rows.find((one) => one.kind === "entry" && one.path === path);
    return row?.kind === "entry" ? row : null;
  };
  const focusRow = (path: string | null) => {
    const element = elementOf(path) ?? treeRef.current;
    // By itself, WebKit would bring it to the middle.
    element?.focus({ preventScroll: true });
    element?.scrollIntoView?.({ block: "nearest" });
  };

  useLayoutEffect(() => useTreeStore.getState().show(place), [place]);
  useEffect(() => {
    if (isClosing) return;
    const look = () => void useTreeStore.getState().renew(place);
    look();
    window.addEventListener("focus", look);
    const endWatching = useEditorStore.subscribe((now, before) => {
      if (now.tabs === before.tabs) return;
      const isSaved = before.tabs.some(
        (tab) =>
          tab.isSaving &&
          diskName(tab.root) === diskName(place.root) &&
          !tabOf(tab.id)?.isSaving,
      );
      if (isSaved) look();
    });
    return () => {
      window.removeEventListener("focus", look);
      endWatching();
    };
  }, [place, isClosing]);

  const focusStop = useRef(() => {});
  /** What had the keyboard here last. It may have lost it since. */
  const focused = useRef<HTMLElement | null>(null);
  const drawn = useRef<TreeRow[]>([]);
  useLayoutEffect(() => {
    focusStop.current = () => focusRow(stop.path);
  });
  useLayoutEffect(() => {
    const tree = treeRef.current;
    const before = drawn.current;
    drawn.current = rows;
    if (!tree || before === rows) return;
    // What comes or goes above does not move what the user reads.
    const top = Math.floor(tree.scrollTop / ROW_HEIGHT);
    const topRow = top > 0 ? before[top] : undefined;
    if (topRow) {
      const now = rows.findIndex(
        ({ kind, path }) => kind === topRow.kind && path === topRow.path,
      );
      if (now >= 0 && now !== top) tree.scrollTop += (now - top) * ROW_HEIGHT;
    }
    // Its row is gone, or there was none. A click on a button or a look at
    // another window can have taken the keyboard from the row before that, so
    // it counts who had it last, and not that the row has lost it.
    const lost = whoLostKeyboard();
    const isLost = lost !== null && lost === focused.current;
    if (isLost || document.activeElement === tree) focusStop.current();
  }, [rows]);
  useLayoutEffect(() => {
    const tree = treeRef.current;
    if (!tree) return;
    const passOn = passOnFrom(tree);
    const endShowing = noteShownTree({ focus: () => focusStop.current() });
    return () => {
      endShowing();
      passOn();
    };
  }, []);

  const open = (row: EntryRow, isForCode: boolean) => {
    if (!row.opens) return;
    if (row.isFolder) {
      void useTreeStore.getState().toggle(row.path);
      return;
    }
    void useEditorStore.getState().openFile(place, row.path);
    if (onChoose) onChoose();
    else if (isForCode) focusEditor();
  };

  const onFocus = ({ target }: FocusEvent<HTMLElement>) => {
    const row = rowAt(target);
    focused.current = target;
    if (row) setStop({ path: row.path, rows });
    // A click below the last row.
    else elementOf(stop.path)?.focus({ preventScroll: true });
  };

  const onClick = (event: MouseEvent) => {
    const row = rowAt(event.target);
    // The second click of two would close what the first one has opened.
    if (row && !(row.isFolder && event.detail > 1)) open(row, false);
  };

  const typed = useRef({ text: "", at: 0 });
  const onKeyDown = (event: KeyboardEvent) => {
    // They are shortcuts.
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    const { key } = event;
    const entries = rows.filter((row) => row.kind === "entry");
    const at = entries.findIndex(({ path }) => path === stop.path);
    const row = entries[at];
    if (!row) return;
    let next: EntryRow | undefined;

    if (key === "ArrowDown") next = entries[at + 1];
    else if (key === "ArrowUp") next = entries[at - 1];
    else if (key === "Home") next = entries[0];
    else if (key === "End") next = entries.at(-1);
    else if (key === "ArrowRight") {
      const below = entries[at + 1];
      if (row.isOpen && below && below.level > row.level) next = below;
      else if (row.isFolder && !row.isOpen) open(row, false);
    } else if (key === "ArrowLeft") {
      if (row.isOpen) open(row, false);
      else {
        next = entries
          .slice(0, at)
          .reverse()
          .find(({ level }) => level < row.level);
      }
    } else if (key === "Enter") {
      // Held down, it would close what it has opened.
      if (!event.repeat) open(row, true);
    } else if ([...key].length === 1) {
      const now = Date.now();
      const isNew = now - typed.current.at > TYPING_MS;
      const text = isNew ? key : typed.current.text + key;
      // A space only belongs to a word that was begun.
      if (text !== " ") {
        typed.current = { text, at: now };
        next = typedRow(rows, stop.path, text);
      }
    } else return;

    event.preventDefault();
    if (next) focusRow(next.path);
  };

  return (
    <div
      ref={treeRef}
      role="tree"
      aria-label={t("editor.tree.label", {
        name: placeName(place.root, project),
      })}
      aria-describedby={notes.get("")}
      // Has the keyboard while there is no row.
      tabIndex={stop.path === null ? 0 : -1}
      className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-contain py-1 outline-none select-none [overflow-anchor:none]"
      onFocus={onFocus}
      onClick={onClick}
      onKeyDown={onKeyDown}
    >
      {rows.map((row) => {
        const { path, level } = row;
        if (row.kind !== "entry") {
          return (
            <div
              key={`${row.kind} ${path}`}
              role="none"
              id={notes.get(path)}
              className="py-1 pr-2 text-[11px] leading-4 break-words text-muted-foreground"
              style={indentOf(level)}
            >
              {row.text ?? t("editor.tree.cut")}
            </div>
          );
        }
        return (
          <Entry
            key={`entry ${path}`}
            path={path}
            name={row.name}
            level={level}
            position={row.position}
            count={row.count}
            isFolder={row.isFolder}
            isOpen={row.isOpen}
            isIgnored={row.isIgnored}
            opens={row.opens}
            mark={markOf(marks, path)}
            noteId={row.isOpen ? notes.get(path) : undefined}
            isStop={path === stop.path}
            isChosen={chosen !== null && diskName(path) === chosen}
          />
        );
      })}
    </div>
  );
}

type EntryProps = Omit<EntryRow, "kind"> & {
  /** `INSIDE`, or a `FileStatus`. */
  mark: string | null;
  noteId: string | undefined;
  /** Tab goes to this one. */
  isStop: boolean;
  isChosen: boolean;
};

const Entry = memo(function Entry({
  path,
  name,
  level,
  position,
  count,
  isFolder,
  isOpen,
  isIgnored,
  opens,
  mark,
  noteId,
  isStop,
  isChosen,
}: EntryProps) {
  const { t } = useTranslation();
  return (
    <div
      role="treeitem"
      data-path={path}
      aria-level={level}
      aria-posinset={position}
      aria-setsize={count}
      aria-expanded={isFolder && opens ? isOpen : undefined}
      aria-selected={isChosen}
      aria-disabled={!opens || undefined}
      aria-describedby={noteId}
      title={opens ? path : t("editor.tree.notOpens")}
      tabIndex={isStop ? 0 : -1}
      style={indentOf(level)}
      className={cn(
        "mx-1 flex h-6 items-center gap-1 rounded-md pr-1.5 text-xs outline-none [contain-intrinsic-size:auto_1.5rem] [content-visibility:auto] focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
        isChosen ? "bg-primary/12" : "hover:bg-accent/60",
        isIgnored || !opens ? "text-muted-foreground/70" : "text-foreground",
      )}
    >
      <span className="grid size-3 shrink-0 place-items-center">
        {isFolder && opens ? (
          <CaretRightIcon
            className={cn("size-3 text-muted-foreground", isOpen && "rotate-90")}
            aria-hidden
          />
        ) : null}
      </span>
      <bdi className="min-w-0 flex-1 truncate text-left" translate="no">
        {name}
      </bdi>
      {mark === null ? null : (
        <>
          {" "}
          <Mark mark={mark} />
        </>
      )}
    </div>
  );
});

function Mark({ mark }: { mark: string }) {
  const { t } = useTranslation();
  if (!isStatus(mark)) {
    const label = mark === INSIDE ? t("editor.tree.changesInside") : mark;
    return (
      <span
        role="img"
        aria-label={label}
        title={label}
        className={cn(
          "grid w-3 shrink-0 place-items-center text-[var(--tone)]",
          STATUS_LOOK.modified.tone,
        )}
      >
        <CircleIcon weight="fill" className="size-1.5" aria-hidden />
      </span>
    );
  }
  const { letter, tone } = STATUS_LOOK[mark];
  const label = t(`git.status.${mark}`);
  return (
    <span
      role="img"
      aria-label={label}
      title={label}
      className={cn(
        "w-3 shrink-0 text-center font-mono text-[10px] font-semibold",
        STATUS_TEXT,
        tone,
      )}
    >
      {letter}
    </span>
  );
}
