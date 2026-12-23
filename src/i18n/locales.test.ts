import { expect, it } from "vitest";
import en from "./locales/en.json";
import tr from "./locales/tr.json";

/**
 * Every text with the names that are put into it. Turkish needs no other text
 * for one than for many.
 */
function textsIn(tree: object, path = ""): string[] {
  return Object.entries(tree).flatMap(([key, value]: [string, unknown]) => {
    const name = `${path}${key}`;
    if (typeof value === "object" && value) return textsIn(value, `${name}.`);
    const names = String(value).match(/\{\{\w+\}\}/g) ?? [];
    const plain = name.replace(/_(?:one|other)$/, "");
    return [[plain, ...new Set(names.sort())].join(" ")];
  });
}

it("has the same texts in both languages", () => {
  const [turkish, english] = [tr, en].map((texts) =>
    [...new Set(textsIn(texts))].sort(),
  );
  expect(turkish).toEqual(english);
});
