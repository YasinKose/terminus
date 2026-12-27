import { getChunks, unifiedMergeView } from "@codemirror/merge";
import type { Extension, StateEffect } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { linesOf } from "./documents";
import { differencesOf } from "./textChanges";

type Taking = { label: string; onTaken: () => void };

/**
 * Shows what the file has wherever the text of the user differs from it, each
 * with a button that takes it. Null: the text cannot be changed. The library
 * would do it all the same.
 */
export function showDifference(
  fileText: string,
  taking: Taking | null,
): Extension {
  return unifiedMergeView({
    original: linesOf(fileText),
    diffConfig: { override: differencesOf },
    collapseUnchanged: {},
    mergeControls:
      taking !== null &&
      ((type, act) => {
        // The other one of the library would only hide the change.
        if (type === "accept") return document.createElement("span");
        const button = document.createElement("button");
        button.type = "button";
        button.textContent = taking.label;
        button.addEventListener("click", (event) => {
          act(event);
          // The button is gone.
          taking.onTaken();
        });
        return button;
      }),
  });
}

/** Goes to the first change below this place, or to the last one. */
export function scrollToChange(
  { state }: EditorView,
  from: number,
): StateEffect<unknown> | null {
  const chunks = getChunks(state)?.chunks ?? [];
  const chunk = chunks.find(({ endB }) => endB >= from) ?? chunks.at(-1);
  if (!chunk) return null;
  const place = Math.min(chunk.fromB, state.doc.length);
  return EditorView.scrollIntoView(place, { y: "center" });
}
