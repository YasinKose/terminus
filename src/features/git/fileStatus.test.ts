import { expect, it } from "vitest";
import en from "@/i18n/locales/en.json";
import { statusOf, STATUS_LOOK } from "./fileStatus";

it.each([
  ["added", true, "untracked", "U"],
  ["conflict", false, "conflict", "C"],
  ["unmerged", false, "conflict", "C"],
  ["added", false, "added", "A"],
  ["deleted", false, "deleted", "D"],
  ["renamed", false, "renamed", "R"],
  ["modified", false, "modified", "M"],
  ["typechange", false, "modified", "M"],
] as const)("%s, untracked: %s, is %s", (status, untracked, is, letter) => {
  expect(statusOf({ status, untracked })).toBe(is);
  expect(STATUS_LOOK[is].letter).toBe(letter);
  expect(en.git.status).toHaveProperty(is);
});
