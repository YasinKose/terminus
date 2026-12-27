import { useEffect } from "react";
import { useOverlays } from "@/components/ui/overlay-mark";
import type { CommandContext } from "@/features/command-palette/commandRegistry";
import { isInCode, ownsChord } from "@/features/editor/keys";
import { isDropped } from "@/lib/utils/dropHeldKey";
import { detectDesktopPlatform } from "@/platform/detection";
import {
  chordFromKeyboardEvent,
  isUnmodifiedTerminalKeystroke,
  matchCommand,
  type ShortcutCommandId,
} from "./shortcutModel";
import { useSettingsStore } from "./settingsStore";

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

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (shortcutRecording) return;

      const target = e.target as HTMLElement | null;
      const hasCode = target instanceof Element && isInCode(target);
      if (
        isEditableTarget(target) &&
        !isTerminalInputTarget(target) &&
        !hasCode
      ) {
        return;
      }

      const chord = chordFromKeyboardEvent(e);
      if (isUnmodifiedTerminalKeystroke(chord)) {
        return;
      }
      if (hasCode && ownsChord(chord, detectDesktopPlatform())) return;
      if (useOverlays.getState().isNavigating || isDropped(e)) return;
      const id = matchCommand(shortcuts, chord);
      if (!id || id === "switchTerminal") return;
      e.preventDefault();
      e.stopPropagation();
      // What it would act on is behind a dialog or a menu.
      if (useOverlays.getState().open > 0) return;
      // Held down it would close one after the other, or open and close.
      if (e.repeat && (id === "closePane" || id === "toggleEditor")) return;
      runCommand(id, context);
    };

    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [context, shortcutRecording, shortcuts]);

  return null;
}
