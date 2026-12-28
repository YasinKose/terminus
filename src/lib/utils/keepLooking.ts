/** What takes long is done less often, so that it keeps nothing busy. */
const REST_PER_LOOK = 20;

/**
 * Looks again and again, and at once when the window gets the focus. Never twice
 * at a time, and not while the window is hidden. `look` can give how long to
 * rest after it. Gives a function that ends it.
 */
export function keepLooking(
  look: () => Promise<number | void>,
  everyMs: number,
  firstAfterMs = 0,
): () => void {
  let timer = 0;
  let isOver = false;
  let isLooking = false;
  /** The window got the focus while a look was running. */
  let isWanted = false;

  const begin = async () => {
    if (isLooking) {
      isWanted = true;
      return;
    }
    window.clearTimeout(timer);
    isLooking = true;
    isWanted = false;
    const began = performance.now();
    let rest: number | void = undefined;
    try {
      if (document.visibilityState !== "hidden") rest = await look();
    } finally {
      isLooking = false;
      const took = performance.now() - began;
      rest ??= Math.max(everyMs, took * REST_PER_LOOK);
      if (!isOver) timer = window.setTimeout(begin, isWanted ? 0 : rest);
    }
  };

  timer = window.setTimeout(begin, firstAfterMs);
  window.addEventListener("focus", begin);
  return () => {
    isOver = true;
    window.clearTimeout(timer);
    window.removeEventListener("focus", begin);
  };
}
