import { useEffect, useRef } from "react";
import type { EditorPlace, KnownFile } from "@/lib/tauri/editor";
import { keepLooking } from "@/lib/utils/keepLooking";
import {
  areFilesClosing,
  editorApi,
  lastSeen,
  noteStamp,
  tabOf,
  useEditorStore,
  type EditorTab,
} from "./editorStore";
import { useTreeStore } from "./treeStore";

export const LOOK_MS = 2000;
/** For a file that is gone: many programs delete it and write it anew. */
const LOOK_AGAIN_MS = 500;

/** Nothing has happened to the tab since it was asked about. */
function isAsAsked(asked: EditorTab): boolean {
  const now = tabOf(asked.id);
  return (
    now !== undefined &&
    !now.isSaving &&
    now.accepted === asked.accepted &&
    now.stamp === asked.stamp &&
    now.outside === asked.outside &&
    !areFilesClosing(now.projectId)
  );
}

/** Notes what has happened to one file. Gives whether nothing is there. */
async function follow(
  place: EditorPlace,
  asked: EditorTab,
  found: KnownFile,
  isStillGone: boolean,
): Promise<boolean> {
  const { id, path } = asked;
  const known = lastSeen(asked);
  if (found.stamp === known.stamp && found.version === known.version) {
    return false;
  }
  if (!isAsAsked(asked)) return false;
  if (found.version !== null && found.version === known.version) {
    if (found.stamp !== null) noteStamp(id, found.stamp);
    return false;
  }
  const file =
    found.stamp === null ? null : await editorApi().read(place, path);
  if (!isAsAsked(asked)) return false;
  const isGone = file === null || file.stamp === null;
  if (!isGone || isStillGone) {
    useEditorStore.getState().noteOutside(id, file);
  }
  return isGone;
}

/**
 * Looks at the open files of a project. Gives the tabs whose file was not there,
 * and gets those of the look before.
 */
async function lookAtFiles(
  projectId: string,
  goneBefore: ReadonlySet<string>,
  isOver: () => boolean,
): Promise<Set<string>> {
  const gone = new Set<string>();
  const tabs = useEditorStore
    .getState()
    .tabs.filter((tab) => tab.projectId === projectId && tab.phase === "ready");
  const lookIn = async (root: string) => {
    const asked = tabs.filter((tab) => tab.root === root);
    const place = { projectId, root };
    const found = await editorApi().look(place, asked.map(lastSeen));
    if (isOver()) return;
    const following = asked.map(async (tab, index) => {
      const isStillGone = goneBefore.has(tab.id);
      const file = found[index];
      if (file && (await follow(place, tab, file, isStillGone))) {
        gone.add(tab.id);
      }
    });
    await Promise.allSettled(following);
  };
  // What fails is tried again soon. Only Save has to say what is wrong.
  await Promise.allSettled([...new Set(tabs.map(({ root }) => root))].map(lookIn));
  return gone;
}

/**
 * Follows what others do to the open files of a project and to the tree, while
 * the user can see them.
 */
export function useOutsideChanges(
  projectId: string,
  /** What the tree shows, if it is shown. */
  place: EditorPlace | null,
  isShown: boolean,
): void {
  const placeRef = useRef(place);
  useEffect(() => {
    placeRef.current = place;
  }, [place]);

  useEffect(() => {
    if (!isShown) return;
    let isOver = false;
    let gone = new Set<string>();
    const lookAtAll = async () => {
      const goneBefore = gone;
      gone = await lookAtFiles(projectId, gone, () => isOver);
      const isNew = [...gone].some((id) => !goneBefore.has(id));
      return isNew ? LOOK_AGAIN_MS : undefined;
    };
    let isFirst = true;
    const lookAtTree = async () => {
      // A tree that has just come is reading everything by itself.
      const joins = isFirst;
      isFirst = false;
      if (!placeRef.current) return;
      await useTreeStore.getState().renew(placeRef.current, { joins });
    };

    // Each for itself: a slow Git must not hold up the files.
    const ends = [lookAtAll, lookAtTree].map((look) =>
      keepLooking(look, LOOK_MS),
    );
    return () => {
      isOver = true;
      for (const end of ends) end();
    };
  }, [projectId, isShown]);
}
