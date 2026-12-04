import type { Caption } from "@modules/session/captions";
import { stripFormatting } from "@platform/output";

export function historySearchText(text: string): string {
  return stripFormatting(text.replace(/\s+/gu, " "));
}

function normalize(text: string): string {
  return historySearchText(text).normalize("NFKC").toLowerCase().trim();
}

export interface HistoryMatch {
  readonly id: string;
  readonly original: boolean;
  readonly rowIndex: number;
}

export function findHistoryMatches(
  rows: readonly Caption[],
  query: string,
): readonly HistoryMatch[] {
  const needle = normalize(query);
  if (needle === "") return [];
  const matches: HistoryMatch[] = [];
  for (let rowIndex = rows.length - 1; rowIndex >= 0; rowIndex--) {
    const row = rows[rowIndex];
    if (!row?.final) continue;
    if (row.translation.state === "committed" && normalize(row.translation.text).includes(needle)) {
      matches.push({ id: row.id, original: false, rowIndex });
    } else if (normalize(row.text).includes(needle)) {
      matches.push({ id: row.id, original: true, rowIndex });
    }
  }
  return matches;
}

export function navigateHistoryMatches(
  matches: readonly HistoryMatch[],
  selectedIndex: number,
  direction: "older" | "newer",
): HistoryMatch | undefined {
  if (selectedIndex === -1) return matches[0];
  if (direction === "newer") {
    return matches.findLast((match) => match.rowIndex > selectedIndex) ?? matches.at(-1);
  }
  return matches.find((match) => match.rowIndex < selectedIndex) ?? matches[0];
}
