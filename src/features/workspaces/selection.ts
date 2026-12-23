let selections = 0;

/**
 * Counts what the user goes to: a workspace, a pane or a terminal. A wish that
 * had to wait can tell from it that the user has gone somewhere else since.
 */
export function noteSelection(): number {
  selections += 1;
  return selections;
}

export function lastSelection(): number {
  return selections;
}
