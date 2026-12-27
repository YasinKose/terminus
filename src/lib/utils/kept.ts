/** `next`, or what is there if it says the same, so that nothing is redrawn. */
export function kept<T>(known: T, next: T): T {
  return JSON.stringify(known) === JSON.stringify(next) ? known : next;
}
