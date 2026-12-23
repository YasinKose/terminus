/** Which Option keys of a Mac act as Meta; the others type characters. */
export const OPTION_AS_META = ["off", "left", "both"] as const;
export type OptionAsMeta = (typeof OPTION_AS_META)[number];

/** A key event does not tell which Option key is held. */
let left = false;

// For the whole window: the key can go down before a terminal has the keyboard.
const follow = (event: KeyboardEvent) => {
  if (event.code === "AltLeft") left = event.type === "keydown";
  else if (!event.altKey || event.code === "AltRight") left = false;
};
window.addEventListener("keydown", follow, true);
window.addEventListener("keyup", follow, true);
window.addEventListener("blur", () => {
  left = false;
});

/** Whether the Option key that is held now is Meta. */
export function isOptionMeta(which: OptionAsMeta): boolean {
  return which === "both" || (which === "left" && left);
}
