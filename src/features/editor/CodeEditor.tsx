import {
  useLayoutEffect,
  useRef,
  type KeyboardEvent,
  type MouseEvent,
} from "react";
import {
  defaultKeymap,
  historyKeymap,
  indentWithTab,
  redo,
  undo,
} from "@codemirror/commands";
import {
  bracketMatching,
  foldGutter,
  foldKeymap,
  indentUnit,
  LanguageDescription,
} from "@codemirror/language";
import { languages } from "@codemirror/language-data";
import {
  highlightSelectionMatches,
  search,
  searchKeymap,
} from "@codemirror/search";
import {
  Compartment,
  EditorState,
  StateEffect,
  type Extension,
} from "@codemirror/state";
import {
  drawSelection,
  EditorView,
  highlightSpecialChars,
  keymap,
  lineNumbers,
  runScopeHandlers,
} from "@codemirror/view";
import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";
import type { TextFile } from "@/lib/tauri/editor";
import { whoHasKeyboard } from "@/lib/utils/keyboardPlace";
import { scrollToChange, showDifference } from "./difference";
import {
  attachView,
  differenceOf,
  differsFromBase,
  noteScroll,
  scrollOf,
  stateOf,
} from "./documents";
import { fileName, useEditorStore } from "./editorStore";
import { editorTheme } from "./editorTheme";
import { noteShownFile, passOnFrom } from "./focusCode";
import { isInCode } from "./keys";
import { menuUndo } from "./menuUndo";
import { readOnlyCode } from "./readOnlyCode";

/** Null for a file whose language nobody knows. */
export const languageOf = (path: string): LanguageDescription | null =>
  LanguageDescription.matchFilename(languages, fileName(path));

/** What CodeMirror says itself, by its English words. */
const phrases = (t: TFunction) => ({
  Find: t("editor.search.find"),
  Replace: t("editor.search.replaceWith"),
  next: t("editor.search.next"),
  previous: t("editor.search.previous"),
  all: t("editor.search.all"),
  "match case": t("editor.search.matchCase"),
  regexp: t("editor.search.regexp"),
  "by word": t("editor.search.byWord"),
  replace: t("editor.search.replace"),
  "replace all": t("editor.search.replaceAll"),
  // Of the search, and of the dialog that goes to a line.
  close: t("common.actions.close"),
  "current match": t("editor.search.currentMatch"),
  "on line": t("editor.search.onLine"),
  "replaced match on line $": t("editor.search.replacedOnLine"),
  "replaced $ matches": t("editor.search.replacedMatches"),
  "Go to line": t("editor.goToLine.title"),
  go: t("editor.goToLine.go"),
  "Fold line": t("editor.fold.fold"),
  "Unfold line": t("editor.fold.unfold"),
  "Folded lines": t("editor.fold.folded"),
  "Unfolded lines": t("editor.fold.unfolded"),
  to: t("editor.fold.to"),
  "folded code": t("editor.fold.code"),
  unfold: t("editor.fold.unfold"),
  "Control character": t("editor.controlCharacter"),
  "Selection deleted": t("editor.selectionDeleted"),
  "$ unchanged lines": t("editor.difference.unchanged"),
  "$ more lines": t("editor.difference.more"),
});

/** The user has been taken to a change of these already. */
const visited = new WeakSet<TextFile>();

/** A makefile with spaces does not work. */
export function indentIn(text: string): string {
  const first = /^(\t|  )[ \t]*\S/m.exec(text);
  return first?.[1] === "\t" ? "\t" : "  ";
}

function placeOf({ doc, selection }: EditorState): string {
  const { head } = selection.main;
  const line = doc.lineAt(head);
  return `${line.number}:${head - line.from + 1}`;
}

type CodeEditorProps = {
  tabId: string;
  path: string;
  isReadOnly: boolean;
  /** Undo and redo work also when it is read only. */
  canGoBack: boolean;
  /** The version that is shown beside the text: see `differenceOf`. */
  difference: string | null;
  /** Line and column of the cursor. */
  onPlace: (place: string) => void;
  /** The user has pressed the keys for it. */
  onSave: () => void;
};

/**
 * One view, which shows one tab after the other. The texts are in
 * `documents.ts` and outlive it.
 */
export function CodeEditor({
  tabId,
  path,
  isReadOnly,
  canGoBack,
  difference,
  onPlace,
  onSave,
}: CodeEditorProps) {
  const { t } = useTranslation();
  const hostRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  /** Keys that were pressed since the text, or a field of it, was entered. */
  const pressed = useRef(new Set<string>());

  /**
   * One that was pressed somewhere else, as the Enter that opened the file, and
   * still is held down must not go on in the text.
   */
  const dropForeignRepeat = (event: KeyboardEvent) => {
    const name = event.code || event.key;
    if (!event.repeat) {
      pressed.current.add(name);
    } else if (!pressed.current.has(name)) {
      event.preventDefault();
      event.stopPropagation();
    }
  };

  /** From the fields that search the text or go to a line. */
  const onFieldKey = (event: KeyboardEvent) => {
    const view = viewRef.current;
    if (!view || event.defaultPrevented) return;
    if (view.contentDOM.contains(event.target as Element)) return;
    if (runScopeHandlers(view, event.nativeEvent, "field")) {
      event.preventDefault();
    }
  };

  /** A click on what the find panel has beside its fields. */
  const keepKeyboard = (event: MouseEvent) => {
    const target = event.target as Element;
    const isField = target.matches(".cm-textfield");
    if (isField || !target.closest("button, label")) return;
    event.preventDefault();
    if (isInCode(document.activeElement)) return;
    const before = whoHasKeyboard();
    if (isInCode(before)) before?.focus();
    else viewRef.current?.focus();
  };

  useLayoutEffect(() => {
    const state = stateOf(tabId);
    if (!state || !hostRef.current) return;
    const view = (viewRef.current ??= new EditorView({
      parent: hostRef.current,
    }));

    const compared = difference === null ? null : differenceOf(tabId);
    const language = new Compartment();
    const description = languageOf(path);
    const extensions: Extension = [
      editorTheme,
      lineNumbers(),
      foldGutter(),
      highlightSpecialChars(),
      drawSelection(),
      bracketMatching(),
      highlightSelectionMatches(),
      search({ top: true }),
      language.of(description?.support ?? []),
      EditorState.allowMultipleSelections.of(true),
      EditorState.tabSize.of(2),
      indentUnit.of(indentIn(state.sliceDoc(0, 20_000))),
      EditorState.phrases.of(phrases(t)),
      isReadOnly
        ? readOnlyCode(canGoBack)
        : [keymap.of(historyKeymap), menuUndo({ undo, redo })],
      EditorView.contentAttributes.of({
        "aria-label": t("editor.code", { path }),
        spellcheck: "false",
        translate: "no",
      }),
      keymap.of([
        {
          key: "Mod-s",
          scope: "editor field",
          preventDefault: true,
          run: () => {
            onSave();
            return true;
          },
        },
        ...searchKeymap,
        ...foldKeymap,
        ...defaultKeymap,
        indentWithTab,
      ]),
      EditorView.updateListener.of(({ docChanged, selectionSet, state }) => {
        if (docChanged) {
          useEditorStore.getState().noteEdit(tabId, differsFromBase(tabId));
        }
        if (docChanged || selectionSet) onPlace(placeOf(state));
      }),
      compared
        ? showDifference(
            compared.text,
            isReadOnly
              ? null
              : {
                  label: t("editor.difference.take"),
                  onTaken: () => view.focus(),
                },
          )
        : [],
    ];
    // The search field of the tab before goes. Left with the keyboard, it would
    // still note its text while the view is changing.
    if (view.dom.contains(document.activeElement)) view.focus();
    view.setState(
      state.update({ effects: StateEffect.reconfigure.of(extensions) }).state,
    );
    const detach = attachView(tabId, view);
    onPlace(placeOf(view.state));

    // Until it was measured, the view is where the tab before it was.
    let isPlaced = false;
    const known = scrollOf(tabId);
    const toChange =
      compared && !visited.has(compared)
        ? scrollToChange(view, known?.value.range.from ?? 0)
        : null;
    const scroll = toChange ?? known;
    if (scroll) {
      view.dispatch({ effects: scroll });
    } else {
      view.scrollDOM.scrollTop = 0;
      view.scrollDOM.scrollLeft = 0;
    }
    view.requestMeasure({
      read: () => {
        isPlaced = true;
        if (compared) visited.add(compared);
      },
    });

    let isShown = true;
    if (description && !description.support) {
      description.load().then(
        (support) => {
          if (isShown) {
            view.dispatch({ effects: language.reconfigure(support) });
          }
        },
        (error) => console.warn("could not load the language", path, error),
      );
    }
    const forget = noteShownFile({ tabId, focus: () => view.focus() });

    return () => {
      isShown = false;
      forget();
      if (isPlaced) noteScroll(tabId, view.scrollSnapshot());
      detach();
    };
  }, [tabId, path, isReadOnly, canGoBack, difference, onPlace, onSave, t]);

  // Below the other one: the text is noted before the view goes.
  useLayoutEffect(() => {
    // The file can become one that has no code, while the user is in it.
    const passOn = hostRef.current && passOnFrom(hostRef.current);
    return () => {
      passOn?.();
      viewRef.current?.destroy();
      viewRef.current = null;
    };
  }, []);

  return (
    <div
      ref={hostRef}
      data-editor-code
      onFocusCapture={() => pressed.current.clear()}
      onKeyDownCapture={dropForeignRepeat}
      onKeyDown={onFieldKey}
      onMouseDown={keepKeyboard}
      className="h-full min-h-0 overflow-hidden"
    />
  );
}
