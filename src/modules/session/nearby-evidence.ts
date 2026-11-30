import type { CaptionSnapshot } from "./captions.js";
import { catchUpPosition, samePosition, type CatchUpPosition } from "./catch-up.js";

type EvidenceRow = CatchUpPosition & { readonly text: string };

const CONTEXT_FINALS = 4;
const MAX_SUPPORTING_FINALS = 5;

function retainedFinals(snapshot: CaptionSnapshot): EvidenceRow[] {
  return snapshot.rows
    .flatMap((row) => {
      const position = catchUpPosition(row);
      return position ? [{ ...position, text: row.text }] : [];
    })
    .sort((left, right) => left.sequence - right.sequence);
}

function evictionReachesWindow(
  evicted: number,
  finals: readonly EvidenceRow[],
  index: number,
): boolean {
  if (evicted < 0) return false;
  if (index < 0) return true;
  const earliest = finals[Math.max(0, index - CONTEXT_FINALS)];
  if (earliest === undefined) return true;
  if (evicted >= earliest.sequence) return true;
  return index < CONTEXT_FINALS;
}

export function evictionUncertain(snapshot: CaptionSnapshot, selected: CatchUpPosition): boolean {
  const finals = retainedFinals(snapshot);
  const index = finals.findIndex((row) => samePosition(row, selected));
  return evictionReachesWindow(snapshot.highestEvictedFinalSequence ?? -1, finals, index);
}

export function captureNearbyEvidence(
  selected: CatchUpPosition,
  snapshot: CaptionSnapshot,
  following: "next" | "through-cutoff" = "next",
) {
  const finals = retainedFinals(snapshot);
  const index = finals.findIndex((row) => samePosition(row, selected));
  const source = finals[index];
  const latest = finals.at(-1);
  const cutoff = latest?.sequence;
  const cutoffAtMs = latest?.atMs;
  if (source === undefined || cutoff === undefined || cutoffAtMs === undefined) return undefined;
  const limit = 8 * 1024;
  let bytes = 2 + Buffer.byteLength(JSON.stringify(source));
  if (bytes > limit) return undefined;
  const before = finals.slice(Math.max(0, index - CONTEXT_FINALS), index);
  const followingLimit = following === "next" ? 1 : MAX_SUPPORTING_FINALS;
  const after = finals.slice(index + 1, index + 1 + followingLimit);
  const candidates = [...after, ...before.toReversed()].slice(0, MAX_SUPPORTING_FINALS);
  const evidence = [source];
  for (const row of candidates) {
    bytes += 1 + Buffer.byteLength(JSON.stringify(row));
    if (bytes > limit) break;
    evidence.push(row);
  }
  const evicted = evictionReachesWindow(snapshot.highestEvictedFinalSequence ?? -1, finals, index);
  return {
    cutoff,
    cutoffAtMs,
    omitted: evidence.length < 1 + candidates.length || evicted,
    uncertain: snapshot.gaps > 0 || evicted,
    evidence: evidence.sort((left, right) => left.sequence - right.sequence),
  };
}
