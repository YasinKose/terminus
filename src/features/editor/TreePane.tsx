import {
  useLayoutEffect,
  useRef,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { flushSync } from "react-dom";
import type { EditorPlace } from "@/lib/tauri/editor";
import { cn } from "@/lib/utils/cn";
import { whoHasKeyboard } from "@/lib/utils/keyboardPlace";
import { TREE_WIDTH } from "./arrange";
import { FileTree } from "./FileTree";
import { focusEditor, passOnFrom } from "./focusCode";

/** Beside the code, over it, or in its place when there is no file. */
export type TreeAt = "beside" | "over" | "alone";

type TreePaneProps = {
  at: TreeAt;
  /** Null until it is known. */
  place: EditorPlace | null;
  name: string;
  /** It stands over the code, and the user is done with it. */
  onLeave: () => void;
  /** What the user can do with it, in its header. */
  children: ReactNode;
};

/** The tree with the name of its folder above it. */
export function TreePane({
  at,
  place,
  name,
  onLeave,
  children,
}: TreePaneProps) {
  const paneRef = useRef<HTMLDivElement>(null);
  const isOver = at === "over";
  useLayoutEffect(() => {
    if (paneRef.current) return passOnFrom(paneRef.current);
  }, []);

  const onBlur = () => {
    // The next one has the keyboard by then.
    window.setTimeout(() => {
      const pane = paneRef.current;
      // It also comes when only the window has lost the focus.
      if (!pane || pane.contains(document.activeElement)) return;
      const who = whoHasKeyboard();
      const isLost = who === null || pane.contains(who);
      flushSync(onLeave);
      if (isLost) focusEditor();
    });
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== "Escape") return;
    event.preventDefault();
    onLeave();
  };

  return (
    <div
      ref={paneRef}
      data-editor-tree
      className={cn(
        "flex min-h-0 flex-col bg-background",
        at === "alone"
          ? "min-w-0 flex-1"
          : "max-w-full shrink-0 border-r border-border/80",
        isOver && "absolute inset-y-0 left-0 z-20 shadow-dialog",
      )}
      style={at === "alone" ? undefined : { width: TREE_WIDTH }}
      onBlur={isOver ? onBlur : undefined}
      onKeyDown={isOver ? onKeyDown : undefined}
    >
      <header className="flex h-11 shrink-0 items-center gap-1 border-b border-border/80 bg-chrome pr-2 pl-3">
        <h2
          className="min-w-0 flex-1 truncate text-xs font-medium"
          title={place?.root}
          translate="no"
        >
          {name}
        </h2>
        {children}
      </header>
      {place ? (
        <FileTree place={place} onChoose={isOver ? onLeave : undefined} />
      ) : null}
    </div>
  );
}
