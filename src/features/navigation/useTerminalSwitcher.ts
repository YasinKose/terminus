import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useOverlays } from "@/components/ui/overlay-mark";
import { isInCode, ownsChord } from "@/features/editor/keys";
import {
  goToTerminal,
  shownTerminal,
} from "@/features/notifications/goToTerminal";
import { listTerminals } from "@/features/sessions/everyTerminal";
import { useSettingsStore } from "@/features/settings/settingsStore";
import {
  chordFromKeyboardEvent,
  chordsEqual,
  isSwitchChord,
  normalizeKey,
  type ShortcutChord,
} from "@/features/settings/shortcutModel";
import { useTerminalStore } from "@/features/terminal/terminalStore";
import { useUiStore } from "@/features/ui/uiStore";
import { dropHeldKey } from "@/lib/utils/dropHeldKey";
import { whoHasKeyboard } from "@/lib/utils/keyboardPlace";
import { detectDesktopPlatform } from "@/platform/detection";
import { noteUse, recentTerminals } from "./recentTerminals";
import {
  firstStop,
  orderForSwitching,
  stepFrom,
  type Direction,
} from "./switchModel";

/** A short press goes to the last terminal without drawing the list. */
export const SHOWN_AFTER_MS = 130;
/** Going through the list quickly does not draw every terminal on the way. */
export const PREVIEW_MS = 80;

type Switching = {
  /** Their order stays while the list is open. */
  ids: string[];
  at: string | null;
  isShown: boolean;
  /** Given up, though the keys are still held down. */
  isDropped: boolean;
  /** Where the user was, and what had the keyboard there. */
  from: string | null;
  home: HTMLElement | null;
  /** The place of the key on the keyboard: with Shift it can be another one. */
  code: string;
};

type Modifiers = Pick<
  KeyboardEvent,
  "ctrlKey" | "altKey" | "metaKey"
>;

const isHeld = (event: Modifiers, chord: ShortcutChord) =>
  (!chord.ctrl || event.ctrlKey) &&
  (!chord.alt || event.altKey) &&
  (!chord.meta || event.metaKey);

const openIds = () => listTerminals().map(({ sessionId }) => sessionId);

function begin(direction: Direction, code: string): Switching | null {
  const { sessions } = useTerminalStore.getState();
  const current = shownTerminal();
  const isStarted = (id: string) => id in sessions;
  const ids = orderForSwitching(openIds(), {
    current,
    recent: recentTerminals(),
    isStarted,
  });
  if (ids.every((id) => id === current)) return null;
  return {
    ids,
    at: firstStop(ids, { current, isStarted }, direction),
    isShown: false,
    isDropped: false,
    from: current,
    home: whoHasKeyboard(),
    code,
  };
}

function swallow(event: KeyboardEvent): void {
  event.preventDefault();
  event.stopImmediatePropagation();
  if (event.type === "keydown") dropHeldKey(event);
}

/** Goes through the terminals for as long as the keys are held down. */
export function useTerminalSwitcher() {
  const chord = useSettingsStore((s) => s.shortcuts.switchTerminal);
  const [switching, setSwitching] = useState<Switching | null>(null);
  // Several keys can come before the next render.
  const now = useRef<Switching | null>(null);

  const change = useCallback((next: Switching | null) => {
    now.current = next;
    setSwitching(next);
    useOverlays.setState({ isNavigating: next !== null });
  }, []);

  const giveUp = useCallback(() => {
    const home = now.current?.home;
    useUiStore.getState().setPreviewed(null);
    change(null);
    if (!home) return;
    // A terminal lost the keyboard while another one was shown in its place.
    window.setTimeout(() => {
      const { open, isNavigating } = useOverlays.getState();
      if (open === 0 && !isNavigating && home.isConnected) home.focus();
    });
  }, [change]);

  const finish = useCallback(() => {
    if (!now.current) return;
    const { at, from, isDropped } = now.current;
    if (isDropped || at === null || !openIds().includes(at)) {
      giveUp();
      return;
    }
    if (from) noteUse(from);
    noteUse(at);
    // First, or the one before it would get the keyboard until then.
    goToTerminal(at);
    change(null);
  }, [change, giveUp]);

  const drop = useCallback(() => {
    if (!now.current) return;
    useUiStore.getState().setPreviewed(null);
    change({ ...now.current, isDropped: true });
  }, [change]);

  const select = useCallback(
    (at: string) => {
      if (now.current) change({ ...now.current, at });
    },
    [change],
  );

  useEffect(() => {
    if (!isSwitchChord(chord)) return;

    const onKeyDown = (event: KeyboardEvent) => {
      const direction = event.shiftKey ? -1 : 1;
      if (!now.current) {
        const pressed = chordFromKeyboardEvent(event);
        if (!chordsEqual({ ...pressed, shift: false }, chord)) return;
        if (useSettingsStore.getState().shortcutRecording) return;
        const isOfCode =
          event.target instanceof Element &&
          isInCode(event.target) &&
          ownsChord(pressed, detectDesktopPlatform());
        if (isOfCode) return;
        swallow(event);
        if (event.repeat || useOverlays.getState().open > 0) return;
        const next = begin(direction, event.code);
        if (next) change(next);
        return;
      }

      swallow(event);
      const key = normalizeKey(event.key);
      const isOver = !isHeld(event, chord);
      if (key === "escape") {
        if (isOver) giveUp();
        else drop();
        return;
      }
      if (isOver) {
        finish();
        return;
      }
      if (now.current.isDropped) return;
      const { code } = now.current;
      const step =
        key === chord.key || (code && event.code === code)
          ? direction
          : ({ arrowdown: 1, arrowup: -1 } as const)[key];
      if (!step) return;
      const open = openIds();
      const ids = now.current.ids.filter((id) => open.includes(id));
      const at = stepFrom(ids, now.current.at, step);
      change({ ...now.current, at, isShown: true });
    };
    const onKeyUp = (event: KeyboardEvent) => {
      if (!now.current) return;
      swallow(event);
      if (!isHeld(event, chord)) finish();
    };
    const onBlur = () => {
      if (now.current) giveUp();
    };

    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("keyup", onKeyUp, true);
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("keyup", onKeyUp, true);
      window.removeEventListener("blur", onBlur);
    };
  }, [change, chord, drop, finish, giveUp]);

  useEffect(
    () =>
      useOverlays.subscribe(({ open, isNavigating }) => {
        if (!now.current) return;
        // Something else took the user to a terminal.
        if (!isNavigating) change(null);
        else if (open > 0) giveUp();
      }),
    [change, giveUp],
  );

  useEffect(
    () => () => {
      if (now.current) useOverlays.setState({ isNavigating: false });
    },
    [],
  );

  const isPending = Boolean(
    switching && !switching.isShown && !switching.isDropped,
  );
  useEffect(() => {
    if (!isPending) return;
    const timer = window.setTimeout(() => {
      if (now.current) change({ ...now.current, isShown: true });
    }, SHOWN_AFTER_MS);
    return () => window.clearTimeout(timer);
  }, [change, isPending]);

  const isListed = Boolean(switching?.isShown && !switching.isDropped);
  const shown = isListed ? switching!.at : null;
  useEffect(() => {
    if (shown === null) return;
    const { setPreviewed } = useUiStore.getState();
    const timer = window.setTimeout(() => setPreviewed(shown), PREVIEW_MS);
    return () => window.clearTimeout(timer);
  }, [shown]);

  return useMemo(
    () => ({
      switching,
      isListed,
      isHeld: (event: Modifiers) => isHeld(event, chord),
      select,
      finish,
      drop,
      giveUp,
    }),
    [chord, drop, finish, giveUp, isListed, select, switching],
  );
}
