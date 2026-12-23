import { useEffect } from "react";
import { useOverlays } from "@/components/ui/overlay-mark";
import type { CommandContext } from "@/features/command-palette/commandRegistry";
import {
  chordFromKeyboardEvent,
  isUnmodifiedTerminalKeystroke,
  matchCommand,
  matchesModifierChord,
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
    case "nextWaiting":
      void ctx.nextWaiting();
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
  const navigatorModifiers = useSettingsStore((s) => s.navigatorModifiers);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (shortcutRecording) return;

      const target = e.target as HTMLElement | null;
      if (isEditableTarget(target) && !isTerminalInputTarget(target)) {
        return;
      }

      const chord = chordFromKeyboardEvent(e);
      if (isUnmodifiedTerminalKeystroke(chord)) {
        return;
      }
      // The workspace navigator is open while they are held.
      if (
        e.key.startsWith("Arrow") &&
        matchesModifierChord(e, navigatorModifiers)
      ) {
        return;
      }
      const id = matchCommand(shortcuts, chord);
      if (!id) return;
      e.preventDefault();
      e.stopPropagation();
      // What it would act on is behind a dialog or a menu.
      if (useOverlays.getState().open > 0) return;
      runCommand(id, context);
    };

    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [context, navigatorModifiers, shortcutRecording, shortcuts]);

  return null;
}
