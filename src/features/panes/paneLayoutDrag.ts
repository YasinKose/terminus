/**
 * Split-divider drag lifecycle.
 *
 * While dragging, CSS layout (and optional xterm fit) may update freely, but
 * PTY resize / SIGWINCH must wait until release — otherwise shells redraw the
 * prompt dozens of times and stack duplicate lines (Kaku #12 / peer terminals).
 */

let dragDepth = 0;
const endListeners = new Set<() => void>();

export function beginPaneLayoutDrag(): void {
  dragDepth += 1;
}

export function endPaneLayoutDrag(): void {
  if (dragDepth === 0) return;
  dragDepth -= 1;
  if (dragDepth === 0) {
    for (const listener of [...endListeners]) {
      listener();
    }
  }
}

export function isPaneLayoutDragging(): boolean {
  return dragDepth > 0;
}

/** Subscribe to the transition from dragging → idle. Returns unsubscribe. */
export function onPaneLayoutDragEnd(listener: () => void): () => void {
  endListeners.add(listener);
  return () => {
    endListeners.delete(listener);
  };
}

/** Test helper — reset module state between tests. */
export function __resetPaneLayoutDragForTests(): void {
  dragDepth = 0;
  endListeners.clear();
}
