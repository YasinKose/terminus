/** WebKit tells only by this code that Enter took a word from an input method. */
export const isComposing = (event: KeyboardEvent) =>
  event.isComposing || event.keyCode === 229;
