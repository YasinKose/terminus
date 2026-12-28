import { useEffect, useRef, useState } from "react";
import { gitApi, locateInput, useGitStore } from "@/features/git/gitStore";
import { useProjectStore } from "@/features/projects/projectStore";
import { useSessionMemory } from "@/features/sessions/sessionMemory";
import { useWorkState } from "@/features/sessions/useWorkState";
import { useTerminalStore } from "@/features/terminal/terminalStore";
import { useUiStore } from "@/features/ui/uiStore";
import type { ProjectRecord } from "@/lib/tauri/contracts";
import type { EditorPlace } from "@/lib/tauri/editor";
import { keepLooking } from "@/lib/utils/keepLooking";
import { areFilesClosing, useEditorStore } from "./editorStore";
import { useTreeStore } from "./treeStore";

/** Leaves time to go past the terminals with the keyboard, as the Git panel. */
const SETTLE_MS = 80;
/** As the Git panel: Claude can go to another worktree at any time. */
export const LOOK_AGAIN_MS = 5_000;

/** Nothing may change under the hands of the user. */
const isTreeInUse = () =>
  Boolean(document.activeElement?.closest("[data-editor-tree]"));

/**
 * The worktree that the Git panel shows, or would show for this terminal: with
 * different ones side by side, the user would change a file of the wrong one.
 * Without any, the folder of the project. Null until it is known. The object
 * stays the same as long as it names the same.
 */
export function usePlace(
  projectId: string,
  sessionId: string | null,
  /** Nobody looks for it while the user cannot see it. */
  isShown = true,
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

  // Claude has just begun or ended something, maybe somewhere else.
  const { state: work } = useWorkState(sessionId ?? "");

  const isAsking = isShown && !isPanelOpen && !isClosing && folder !== null;
  const hasPlace = useRef(false);
  useEffect(() => {
    hasPlace.current = place !== null;
  });
  /** The choice of the user that the last answer was for. */
  const answered = useRef<string | null>(null);
  useEffect(() => {
    if (!isAsking) return;
    const choice = JSON.stringify([projectId, sessionId, pin]);
    let isOver = false;
    const look = async () => {
      let root: string | null = null;
      let hasFailed = false;
      try {
        const input = locateInput({ projectId, sessionId }, pin);
        root = (await gitApi().locate(input)).root;
      } catch (error) {
        hasFailed = true;
        console.warn("could not find the worktree of a terminal", error);
      }
      // An answer that still comes is for another terminal.
      if (isOver) return;
      // The user has asked for nothing else.
      const canStay =
        answered.current === choice && hasPlace.current && !isGone;
      if (canStay && (hasFailed || isTreeInUse())) return;
      answered.current = choice;
      const next = { projectId, root: root ?? folder };
      setFound((now) =>
        now?.projectId === projectId && now.root === next.root ? now : next,
      );
    };
    const settle = hasPlace.current ? SETTLE_MS : 0;
    const end = keepLooking(look, LOOK_AGAIN_MS, settle);
    return () => {
      isOver = true;
      end();
    };
  }, [isAsking, projectId, sessionId, folder, pin, cwd, memory, isGone, work]);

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
