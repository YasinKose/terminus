/** What is still held down and has done its work, by key and by place. */
const done = new Set<string>();
let isListening = false;

const namesOf = ({ key, code }: Pick<KeyboardEvent, "key" | "code">) =>
  [key, code].filter(Boolean).map((name) => name.toLowerCase());

/** It is still held down since it did its work. */
export function isDropped(event: KeyboardEvent): boolean {
  const isKnown = namesOf(event).some((name) => done.has(name));
  return isKnown && event.type === "keydown" && event.repeat;
}

function onKey(event: KeyboardEvent): void {
  if (isDropped(event)) {
    event.preventDefault();
    event.stopImmediatePropagation();
    return;
  }
  // Let go, or pressed again.
  for (const name of namesOf(event)) done.delete(name);
}

/**
 * A key that still is held down when it has done its work must not go on in the
 * terminal: Enter would answer what it asks, Escape would stop its program.
 */
export function dropHeldKey(
  key: Pick<KeyboardEvent, "key" | "code">,
): void {
  if (!isListening) {
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("keyup", onKey, true);
    isListening = true;
  }
  for (const name of namesOf(key)) done.add(name);
}

/** For a menu: the key that opens it, or chooses in it, does so once. */
export function dropMenuKey({
  key,
  code,
}: Pick<KeyboardEvent, "key" | "code">): void {
  if (key === "Enter" || key === " ") dropHeldKey({ key, code });
}

/**
 * For the content of a question. One key press gives one answer: none when the
 * key was held down before it, and what it answered is all that it does.
 */
export const oneAnswerPerKey = {
  onKeyDownCapture: (event: {
    key: string;
    code: string;
    repeat: boolean;
    preventDefault: () => void;
  }): void => {
    const presses = event.key === "Enter" || event.key === " ";
    if (event.repeat && presses) event.preventDefault();
    dropMenuKey(event);
  },
  onEscapeKeyDown: dropHeldKey,
};
