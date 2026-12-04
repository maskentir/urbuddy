import type { Caption } from "@modules/session/captions";
import { stripFormatting } from "@platform/output";

export function historySearchText(text: string): string {
  return stripFormatting(text.replace(/\s+/gu, " "));
}

function normalize(text: string): string {
  return historySearchText(text).normalize("NFKC").toLowerCase().trim();
}

export function findHistoryMatch(
  rows: readonly Caption[],
  query: string,
  beforeId?: string,
): { readonly id: string; readonly original: boolean } | undefined {
  const needle = normalize(query);
  if (needle === "") return undefined;
  const beforeIndex = rows.findIndex((row) => row.id === beforeId);
  const start = beforeIndex === -1 ? rows.length : beforeIndex;
  for (let offset = 0; offset < rows.length; offset++) {
    const row = rows[(start - 1 - offset + rows.length) % rows.length];
    if (!row?.final) continue;
    if (row.translation.state === "committed" && normalize(row.translation.text).includes(needle))
      return { id: row.id, original: false };
    if (normalize(row.text).includes(needle)) return { id: row.id, original: true };
  }
  return undefined;
}
