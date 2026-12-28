import { flushSync } from "react-dom";
import {
  isEditorMeant,
  takeKeyboardBack,
  watchEditor,
} from "@/features/editor/focusCode";
import { terminalCover } from "@/features/ui/uiStore";

/** Changes that run now and bring terminals in sight that nobody has chosen. */
let quiet = 0;
/** Whether the user has gone to the editor since they picked a terminal. */
let hasLeft: (() => boolean) | null = null;

/**
 * For a change after which another terminal is in sight, only because one was
 * closed, hidden or moved, or could not be. Gives what has to run right after
 * it.
 */
export function beQuiet(): () => void {
  quiet += 1;
  return () => {
    try {
      // Not later: what comes in sight now would no longer know.
      flushSync(() => {});
    } finally {
      quiet -= 1;
    }
    takeKeyboardBack();
  };
}

/** The same around a change that takes a while, also when it fails. */
export async function quietly(change: () => Promise<unknown>): Promise<void> {
  const end = beQuiet();
  try {
    await change();
  } finally {
    end();
  }
}

/** What comes in sight was not chosen by the user. */
export const isQuiet = (): boolean => quiet > 0;

/** Around what opens a terminal that the user has picked. The last one counts. */
export async function whileOpening(open: () => Promise<void>): Promise<void> {
  const own = watchEditor();
  hasLeft = own;
  try {
    await open();
  } finally {
    if (hasLeft === own) hasLeft = null;
  }
}

/**
 * Whether a terminal that comes in sight may take the keyboard. Not from an
 * editor to which the user has gone since, nor when nobody has chosen it. Never
 * behind Jira.
 */
export function mayTakeKeyboard(): boolean {
  if (terminalCover() === "jira") return false;
  if (hasLeft?.()) return false;
  return !isQuiet() || !isEditorMeant();
}
