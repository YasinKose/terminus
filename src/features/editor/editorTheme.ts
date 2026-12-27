import { HighlightStyle, syntaxHighlighting } from "@codemirror/language";
import type { Extension } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { tags } from "@lezer/highlight";

const mix = (color: string, percent: number) =>
  `color-mix(in oklab, var(${color}) ${percent}%, transparent)`;

/**
 * Colours of the palette only. CodeMirror brings its own for light and dark:
 * what has one there is named here, as exactly as there.
 */
export const editorTheme: Extension = [
  EditorView.theme({
    "&": {
      height: "100%",
      backgroundColor: "transparent",
      color: "var(--foreground)",
      fontSize: "13px",
    },
    // The cursor shows who has the keyboard.
    "&.cm-focused": { outline: "none" },
    ".cm-scroller": {
      fontFamily: "var(--font-code)",
      lineHeight: "1.7",
      overflow: "auto",
      overscrollBehavior: "contain",
    },
    ".cm-content": {
      minHeight: "100%",
      padding: "10px 0 96px",
    },
    ".cm-line": { padding: "0 16px 0 10px" },
    ".cm-cursor, .cm-dropCursor": { borderLeftColor: "var(--foreground)" },
    ".cm-gutters": {
      border: "none",
      borderRight: `1px solid ${mix("--border", 70)}`,
      backgroundColor: "var(--surface-sunken)",
      color: mix("--muted-foreground", 72),
    },
    ".cm-lineNumbers .cm-gutterElement": {
      minWidth: "34px",
      padding: "0 2px 0 8px",
      fontVariantNumeric: "tabular-nums",
    },
    ".cm-foldGutter .cm-gutterElement": {
      width: "14px",
      textAlign: "center",
      color: "var(--muted-foreground)",
    },
    ".cm-foldPlaceholder": {
      padding: "0 4px",
      border: "1px solid var(--border)",
      borderRadius: "4px",
      backgroundColor: "var(--surface-raised)",
      color: "var(--muted-foreground)",
    },
    ".cm-selectionBackground, &.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground":
      { background: mix("--primary", 24) },
    // Selected code keeps its colours, unlike other text.
    ".cm-content ::selection": { color: "currentColor" },
    ".cm-selectionMatch": { backgroundColor: mix("--primary", 14) },
    "&.cm-focused .cm-matchingBracket": {
      backgroundColor: mix("--ring", 28),
    },
    "&.cm-focused .cm-nonmatchingBracket": {
      backgroundColor: mix("--status-danger", 24),
    },
    ".cm-specialChar": { color: "var(--status-danger)" },
    ".cm-searchMatch": {
      backgroundColor: mix("--status-warning", 24),
      outline: `1px solid ${mix("--status-warning", 52)}`,
    },
    ".cm-searchMatch.cm-searchMatch-selected": {
      backgroundColor: mix("--status-warning", 48),
    },
    // The difference: what the file has, and what the user has.
    ".cm-deletedChunk": {
      padding: "0 16px 0 10px",
      backgroundColor: mix("--status-danger", 10),
    },
    "&.cm-merge-b .cm-deletedChunk .cm-deletedText": {
      background: mix("--status-danger", 26),
    },
    "&.cm-merge-b .cm-changedLine": {
      backgroundColor: mix("--status-success", 10),
    },
    "&.cm-merge-b .cm-changedText": {
      background: mix("--status-success", 26),
    },
    "&.cm-merge-b .cm-deletedLineGutter": {
      background: mix("--status-danger", 70),
    },
    "&.cm-merge-b .cm-changedLineGutter": {
      background: mix("--status-success", 70),
    },
    // In a row of its own: over the text it would hide what is different.
    ".cm-deletedChunk .cm-chunkButtons": { position: "static" },
    ".cm-deletedChunk button": {
      height: "20px",
      margin: "2px 0",
      padding: "0 8px",
      border: "1px solid var(--border)",
      borderRadius: "6px",
      backgroundColor: "var(--surface-raised)",
      color: "var(--foreground)",
      fontFamily: "var(--font-ui)",
      fontSize: "11px",
      lineHeight: "18px",
      "&:hover": { backgroundColor: "var(--accent)" },
    },
    ".cm-collapsedLines": {
      padding: "3px 10px",
      background: "var(--surface-raised)",
      color: "var(--muted-foreground)",
      fontFamily: "var(--font-ui)",
      fontSize: "11px",
    },
    ".cm-panels": {
      backgroundColor: "var(--chrome)",
      color: "var(--foreground)",
      fontFamily: "var(--font-ui)",
      fontSize: "12px",
    },
    ".cm-panels.cm-panels-top": {
      borderBottom: `1px solid ${mix("--border", 80)}`,
    },
    ".cm-panels.cm-panels-bottom": {
      borderTop: `1px solid ${mix("--border", 80)}`,
    },
    ".cm-panel.cm-search": { padding: "6px 32px 6px 10px" },
    ".cm-panel.cm-search input, .cm-panel.cm-search button, .cm-panel.cm-search label":
      { margin: "2px 6px 2px 0" },
    ".cm-panel.cm-search label": {
      display: "inline-flex",
      alignItems: "center",
      height: "24px",
      fontSize: "11px",
      verticalAlign: "middle",
    },
    ".cm-panel.cm-search [name=close]": {
      top: "6px",
      right: "10px",
      width: "24px",
      height: "24px",
      margin: "0",
      borderRadius: "6px",
      color: "var(--muted-foreground)",
      fontSize: "14px",
      "&:hover": {
        backgroundColor: "var(--accent)",
        color: "var(--accent-foreground)",
      },
    },
    ".cm-panel.cm-dialog": {
      padding: "6px 32px 6px 10px",
      "& label": { fontSize: "11px" },
    },
    ".cm-dialog-close": { top: "6px", right: "14px" },
    ".cm-textfield": {
      height: "24px",
      padding: "0 6px",
      border: "1px solid var(--border)",
      borderRadius: "6px",
      backgroundColor: "var(--background)",
      color: "var(--foreground)",
      fontSize: "12px",
    },
    ".cm-button": {
      height: "24px",
      padding: "0 8px",
      border: "1px solid var(--border)",
      borderRadius: "6px",
      backgroundColor: "var(--surface-raised)",
      backgroundImage: "none",
      color: "var(--foreground)",
      fontSize: "11px",
      "&:hover": { backgroundColor: "var(--accent)" },
      "&:active": { backgroundImage: "none" },
    },
  }),
  syntaxHighlighting(
    HighlightStyle.define([
      { tag: [tags.comment, tags.docComment], color: "var(--syntax-comment)" },
      {
        tag: [tags.keyword, tags.modifier, tags.controlKeyword],
        color: "var(--syntax-keyword)",
        fontWeight: "600",
      },
      {
        tag: [tags.string, tags.special(tags.string), tags.regexp],
        color: "var(--syntax-string)",
      },
      {
        tag: [tags.number, tags.bool, tags.null],
        color: "var(--syntax-number)",
      },
      {
        tag: [tags.typeName, tags.className, tags.namespace],
        color: "var(--syntax-type)",
      },
      {
        tag: [tags.function(tags.variableName), tags.labelName],
        color: "var(--syntax-function)",
      },
      {
        tag: [tags.definition(tags.variableName), tags.propertyName],
        color: "var(--syntax-property)",
      },
      {
        tag: [tags.operator, tags.punctuation, tags.bracket],
        color: "var(--syntax-punctuation)",
      },
      { tag: [tags.meta, tags.annotation], color: "var(--status-special)" },
      { tag: tags.invalid, color: "var(--status-danger)" },
    ]),
  ),
];
