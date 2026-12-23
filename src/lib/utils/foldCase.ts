/**
 * Upper and lower case alike, also for the Turkish ı and İ. Each letter stays
 * at its place, so a place in the result is one in the text.
 */
export function foldCase(text: string): string {
  return text.replace(/[Iİı]/g, "i").toLowerCase();
}
