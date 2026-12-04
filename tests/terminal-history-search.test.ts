import type { Caption } from "@modules/session/captions";
import { findHistoryMatches, navigateHistoryMatches } from "@presentation/terminal-history-search";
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

test("orders matching final captions newest first and records the matching track", () => {
  const matches = findHistoryMatches(rows, "  STAGING  gate ");
  expect(matches).toEqual([
    { id: "translated", original: false, rowIndex: 1 },
    { id: "earlier", original: true, rowIndex: 0 },
  ]);
});

test("navigates both directions from matching and unrelated rows with wraparound", () => {
  const searchRows: readonly Caption[] = [
    ...rows,
    {
      id: "latest",
      revision: 1,
      text: "The staging gate passed.",
      final: true,
      atMs: 3_000,
      translation: { state: "unavailable" },
    },
  ];
  const matches = findHistoryMatches(searchRows, "staging gate");
  expect(navigateHistoryMatches(matches, -1, "older")?.id).toBe("latest");
  expect(navigateHistoryMatches(matches, 2, "older")?.id).toBe("translated");
  expect(navigateHistoryMatches(matches, 2, "newer")?.id).toBe("latest");
  expect(navigateHistoryMatches(matches, 0, "older")?.id).toBe("latest");
  expect(navigateHistoryMatches(matches, 3, "newer")?.id).toBe("earlier");
});

test("returns no matches for an empty or unmatched query", () => {
  expect(findHistoryMatches(rows, "   ")).toEqual([]);
  expect(findHistoryMatches(rows, "production gate")).toEqual([]);
});
