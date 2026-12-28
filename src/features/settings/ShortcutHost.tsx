import { useEffect, useRef } from "react";
import { useOverlays } from "@/components/ui/overlay-mark";
import type { CommandContext } from "@/features/command-palette/commandRegistry";
import { isInCode, ownsChord } from "@/features/editor/keys";
import { isInJira } from "@/features/jira/places";
import { isDropped } from "@/lib/utils/dropHeldKey";
import { detectDesktopPlatform } from "@/platform/detection";
import {
  chordFromKeyboardEvent,
  chordsEqual,
  isUnmodifiedTerminalKeystroke,
  matchCommand,
  type ShortcutChord,
  type ShortcutCommandId,
} from "./shortcutModel";
import { useSettingsStore } from "./settingsStore";

/** Held down it would close one after the other, or open and close. */
const ONCE_A_PRESS: ReadonlySet<ShortcutCommandId> = new Set([
  "closePane",
  "toggleEditor",
  "toggleJira",
]);

/**
 * Also from a field of Jira. In other fields the system gets the keys, and with
 * the one that closes a pane its menu would ask to quit Terminus.
 */
const CLOSES_JIRA: ReadonlySet<ShortcutCommandId> = new Set([
  "closePane",
  "toggleJira",
]);

function isEditableTarget(target: HTMLElement | null): boolean {
  if (!target) return false;
  return (
    target.tagName === "INPUT" ||
    target.tagName === "TEXTAREA" ||
    target.tagName === "SELECT" ||
    target.isContentEditable
  );
}

function isTerminalInputTarget(target: HTMLElement | null): boolean {
  if (!target) return false;
  return (
    target.classList.contains("xterm-helper-textarea") ||
    target.closest(".xterm") !== null
  );
}

function runCommand(id: ShortcutCommandId, ctx: CommandContext): void {
  switch (id) {
    case "commandPalette":
      void ctx.openPalette();
      break;
    case "newWorkspace":
      void ctx.newWorkspace();
      break;
    case "newTerminal":
      void ctx.newTerminal();
      break;
    case "splitHorizontal":
      void ctx.splitHorizontal();
      break;
    case "splitVertical":
      void ctx.splitVertical();
      break;
    case "closePane":
      ctx.closePane();
      break;
    case "hidePane":
      void ctx.hidePane();
      break;
    case "toggleWaiting":
      ctx.toggleWaiting();
      break;
    case "answerQuestions":
      ctx.answerQuestions();
      break;
    case "nextWaiting":
      void ctx.nextWaiting();
      break;
    case "switchTerminal":
      // Lives for as long as its keys are held: TerminalSwitcher.
      break;
    case "previousTerminal":
      void ctx.previousTerminal();
      break;
    case "toggleFocus":
      ctx.toggleFocus();
      break;
    case "toggleZen":
      ctx.toggleZen();
      break;
    case "toggleSidebar":
      ctx.toggleSidebar();
      break;
    case "toggleEditor":
      ctx.toggleEditor();
      break;
    case "toggleJira":
      ctx.toggleJira();
      break;
    case "nextWorkspace":
      void ctx.nextWorkspace();
      break;
    case "prevWorkspace":
      void ctx.prevWorkspace();
      break;
    case "openSettings":
      ctx.openSettings();
      break;
    case "findInTerminal":
      ctx.findInTerminal();
      break;
    case "findInTerminals":
      ctx.findInTerminals();
      break;
    case "askForTerminal":
      ctx.askForTerminal();
      break;
    case "prevCommand":
      ctx.goToCommand("previous");
      break;
    case "nextCommand":
      ctx.goToCommand("next");
      break;
    case "focusPaneLeft":
      void ctx.focusNeighborPane("left");
      break;
    case "focusPaneRight":
      void ctx.focusNeighborPane("right");
      break;
    case "focusPaneUp":
      void ctx.focusNeighborPane("top");
      break;
    case "focusPaneDown":
      void ctx.focusNeighborPane("bottom");
      break;
  }
}

export function ShortcutHost({ context }: { context: CommandContext }) {
  const shortcuts = useSettingsStore((s) => s.shortcuts);
  const shortcutRecording = useSettingsStore((s) => s.shortcutRecording);
  /** The last shortcut, until its key is pressed for something else. */
  const last = useRef<{ code: string; chord: ShortcutChord } | null>(null);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (shortcutRecording) return;

      const chord = chordFromKeyboardEvent(e);
      const code = e.code || chord.key;
      if (last.current?.code === code) {
        if (!e.repeat) {
          last.current = null;
        } else if (!chordsEqual(chord, last.current.chord)) {
          // Command was let go first. The letter alone would be typed into what
          // has the keyboard now, as the question of an agent.
          e.preventDefault();
          e.stopPropagation();
          return;
        }
      }

      const target = e.target as HTMLElement | null;
      const hasCode = target instanceof Element && isInCode(target);
      const isInField =
        isEditableTarget(target) && !isTerminalInputTarget(target) && !hasCode;
      if (isInField && !isInJira(target)) return;

      if (isUnmodifiedTerminalKeystroke(chord)) {
        return;
      }
      const isWriting = hasCode || isInField;
      if (isWriting && ownsChord(chord, detectDesktopPlatform())) return;
      if (useOverlays.getState().isNavigating || isDropped(e)) return;
      const id = matchCommand(shortcuts, chord);
      if (!id || id === "switchTerminal") return;
      // Enter is what sends in a field, with a modifier too.
      const mayAct = CLOSES_JIRA.has(id) && chord.key !== "enter";
      if (isInField && !mayAct) return;
      e.preventDefault();
      e.stopPropagation();
      last.current = { code, chord };
      // What it would act on is behind a dialog or a menu.
      if (useOverlays.getState().open > 0) return;
      if (e.repeat && ONCE_A_PRESS.has(id)) return;
      runCommand(id, context);
    };

    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [context, shortcutRecording, shortcuts]);

  return null;
}
