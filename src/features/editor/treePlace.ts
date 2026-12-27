import { useEffect, useRef, useState } from "react";
import { gitApi, locateInput, useGitStore } from "@/features/git/gitStore";
import { useProjectStore } from "@/features/projects/projectStore";
import { useSessionMemory } from "@/features/sessions/sessionMemory";
import { useTerminalStore } from "@/features/terminal/terminalStore";
import { useUiStore } from "@/features/ui/uiStore";
import type { ProjectRecord } from "@/lib/tauri/contracts";
import type { EditorPlace } from "@/lib/tauri/editor";
import { areFilesClosing, useEditorStore } from "./editorStore";
import { useTreeStore } from "./treeStore";

/** Leaves time to go past the terminals with the keyboard, as the Git panel. */
const SETTLE_MS = 80;

/**
 * The worktree that the Git panel shows, or would show for this terminal: with
 * different ones side by side, the user would change a file of the wrong one.
 * Without any, the folder of the project. Null until it is known. The object
 * stays the same as long as it names the same.
 */
export function usePlace(
  projectId: string,
  sessionId: string | null,
): EditorPlace | null {
  const folder = useProjectStore(
    (s) => s.projects.find(({ id }) => id === projectId)?.canonicalPath ?? null,
  );
  const [found, setFound] = useState<EditorPlace | null>(null);
  const place = found?.projectId === projectId ? found : null;

  const isPanelOpen = useUiStore((s) => s.sidePanel === "git");
  /** Null while the panel does not know it either. */
  const ofPanel = useGitStore((s) => {
    if (!isPanelOpen || s.target?.projectId !== projectId) return null;
    return s.root ?? (s.loading ? null : folder);
  });
  // Now and not in an effect, or both would be drawn with different ones.
  if (ofPanel !== null && place?.root !== ofPanel) {
    setFound({ projectId, root: ofPanel });
  }

  // All that `locateInput` is about, and where the terminal is.
  const pin = useGitStore((s) => s.pins[projectId] ?? null);
  const cwd = useTerminalStore((s) =>
    sessionId ? s.sessions[sessionId]?.cwd : null,
  );
  const memory = useSessionMemory((s) => {
    const { claude, cwd: stoppedIn } =
      (sessionId && s.entries[sessionId]) || {};
    return JSON.stringify([claude, stoppedIn]);
  });
  const isClosing = useEditorStore((s) => areFilesClosing(projectId, s));
  /** Its worktree was removed. */
  const isGone = useTreeStore(
    (s) => s.place?.projectId === projectId && Object.hasOwn(s.problems, ""),
  );

  const isAsking = !isPanelOpen && !isClosing && folder !== null;
  const hasPlace = useRef(false);
  useEffect(() => {
    hasPlace.current = place !== null;
  });
  useEffect(() => {
    if (!isAsking) return;
    let newest = 0;
    const look = async () => {
      const own = ++newest;
      let root: string | null = null;
      try {
        const input = locateInput({ projectId, sessionId }, pin);
        root = (await gitApi().locate(input)).root;
      } catch (error) {
        console.warn("could not find the worktree of a terminal", error);
      }
      if (own !== newest) return;
      const next = { projectId, root: root ?? folder };
      setFound((now) =>
        now?.projectId === projectId && now.root === next.root ? now : next,
      );
    };
    const timer = window.setTimeout(
      () => void look(),
      hasPlace.current ? SETTLE_MS : 0,
    );
    const onFocus = () => void look();
    window.addEventListener("focus", onFocus);
    return () => {
      // An answer that still comes is for another terminal.
      newest += 1;
      window.clearTimeout(timer);
      window.removeEventListener("focus", onFocus);
    };
  }, [isAsking, projectId, sessionId, folder, pin, cwd, memory, isGone]);

  return place;
}

/** For the user: the project, or a worktree by the name of its folder. */
export function placeName(
  root: string,
  project: ProjectRecord | undefined,
): string {
  if (project && root === project.canonicalPath) return project.displayName;
  return root.split(/[/\\]/).filter(Boolean).at(-1) ?? root;
}
