import "@testing-library/jest-dom/vitest";
import { cleanup } from "@testing-library/react";
import { afterEach } from "vitest";
import i18n from "@/i18n";

// jsdom has none, and CodeMirror measures its text with it.
Range.prototype.getClientRects ??= () => [] as unknown as DOMRectList;

afterEach(async () => {
  cleanup();
  await i18n.changeLanguage("en");
});
