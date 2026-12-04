import type { Caption } from "@modules/session/captions";
import { findHistoryMatch } from "@presentation/terminal-history-search";
import { expect, test } from "vitest";

const rows: readonly Caption[] = [
  {
    id: "earlier",
    revision: 1,
    text: "Review the staging gate.",
    final: true,
    atMs: 0,
    translation: { state: "unavailable" },
  },
  {
    id: "translated",
    revision: 1,
    text: "Confirm the launch conditions.",
    final: true,
    atMs: 1_000,
    translation: { state: "committed", text: "Periksa staging gate.", uncertain: false },
  },
  {
    id: "preview",
    revision: 1,
    text: "An unrelated draft.",
    final: false,
    atMs: 2_000,
    translation: { state: "provisional", text: "staging gate", uncertain: false },
  },
];

test("finds the latest source or committed translation and cycles toward earlier results", () => {
  const first = findHistoryMatch(rows, "  STAGING  gate ");
  expect(first).toEqual({ id: "translated", original: false });
  const next = findHistoryMatch(rows, "staging gate", first?.id);
  expect(next).toEqual({ id: "earlier", original: true });
  expect(findHistoryMatch(rows, "staging gate", next?.id)).toEqual(first);
});

test("does not select a row for an empty or unmatched query", () => {
  expect(findHistoryMatch(rows, "   ")).toBeUndefined();
  expect(findHistoryMatch(rows, "production gate")).toBeUndefined();
});
