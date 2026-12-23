import { useCallback, useLayoutEffect, useRef, type KeyboardEvent } from "react";

export const GRACE_MS = 500;

/**
 * Tells whether a key was meant for `what` stands there now. One that is still
 * held down, or was on its way when something else came in its place, was not.
 */
export function useMeantKeys(
  what: string,
): (event: Pick<KeyboardEvent, "repeat">) => boolean {
  const since = useRef(0);
  useLayoutEffect(() => {
    since.current = Date.now();
  }, [what]);
  return useCallback(
    ({ repeat }) => !repeat && Date.now() - since.current >= GRACE_MS,
    [],
  );
}
