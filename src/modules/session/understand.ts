import { z } from "zod";

import type { AssistanceSlot } from "./assistance.js";
import type { CaptionSnapshot } from "./captions.js";
import {
  catchUpPosition,
  catchUpSource,
  citationSchema,
  matches,
  positionSchema,
  samePosition,
  type CatchUpCitation,
  type CatchUpPosition,
} from "./catch-up.js";

const claimSchema = z.strictObject({
  kind: z.enum(["stated", "inferred", "unknown"]),
  text: z.string().trim().min(1).max(320),
  citations: z.array(citationSchema).min(1).max(6),
});
const explanationSchema = z
  .strictObject({
    sessionId: z.string(),
    generation: z.number().int().positive(),
    selected: positionSchema,
    cutoff: z.number().int().nonnegative(),
    targetLanguage: z.string().min(1),
    quote: z.string().trim().min(1).max(160),
    claims: z.array(claimSchema).min(1).max(3),
  })
  .refine(({ claims }) => new Set(claims.map(({ kind }) => kind)).size === claims.length);

type UnderstandClaim = z.infer<typeof claimSchema>;
type EvidenceRow = CatchUpPosition & { readonly text: string };
interface UnderstandRange {
  readonly selected: CatchUpPosition;
  readonly cutoff: number;
  readonly cutoffAtMs: number;
  readonly targetLanguage: string;
  readonly omitted: boolean;
  readonly uncertain: boolean;
}
interface UnderstandRequest extends UnderstandRange {
  readonly sessionId: string;
  readonly generation: number;
  readonly evidence: readonly EvidenceRow[];
}
export type UnderstandOperation = (
  request: UnderstandRequest,
  signal: AbortSignal,
) => Promise<unknown>;
export type UnderstandView =
  | { readonly status: "unavailable"; readonly reason: string }
  | { readonly status: "pending"; readonly range: UnderstandRange }
  | {
      readonly status: "ready";
      readonly range: UnderstandRange;
      readonly quote: string;
      readonly claims: readonly UnderstandClaim[];
      readonly evidence: readonly CatchUpCitation[];
    };

const CONTEXT_FINALS = 4;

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

function evictionUncertain(snapshot: CaptionSnapshot, selected: CatchUpPosition): boolean {
  const finals = retainedFinals(snapshot);
  const index = finals.findIndex((row) => samePosition(row, selected));
  return evictionReachesWindow(snapshot.highestEvictedFinalSequence ?? -1, finals, index);
}

export function captureUnderstand(
  sessionId: string,
  generation: number,
  targetLanguage: string,
  selected: CatchUpPosition,
  snapshot: CaptionSnapshot,
): UnderstandRequest | undefined {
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
  const next = finals[index + 1];
  const candidates = [...(next ? [next] : []), ...before.toReversed()];
  const evidence = [source];
  for (const row of candidates) {
    bytes += 1 + Buffer.byteLength(JSON.stringify(row));
    if (bytes > limit) break;
    evidence.push(row);
  }
  return {
    sessionId,
    generation,
    targetLanguage,
    selected,
    cutoff,
    cutoffAtMs,
    omitted: finals.length > evidence.length || snapshot.dropped > 0,
    uncertain:
      snapshot.gaps > 0 ||
      evictionReachesWindow(snapshot.highestEvictedFinalSequence ?? -1, finals, index),
    evidence: evidence.sort((left, right) => left.sequence - right.sequence),
  };
}

export function readUnderstand(
  request: UnderstandRequest,
  value: unknown,
  snapshot: CaptionSnapshot,
): UnderstandView | undefined {
  const result = explanationSchema.safeParse(value);
  if (!result.success) return undefined;
  const { sessionId, generation, targetLanguage, selected, cutoff, quote, claims } = result.data;
  const source = catchUpSource(snapshot, selected);
  if (
    sessionId !== request.sessionId ||
    generation !== request.generation ||
    targetLanguage !== request.targetLanguage ||
    cutoff !== request.cutoff ||
    !samePosition(selected, request.selected) ||
    !source?.text.includes(quote)
  )
    return undefined;
  const scoped = claims.filter(
    (claim) =>
      claim.citations.some((citation) => matches(citation, selected)) &&
      claim.citations.every((citation) => request.evidence.some((row) => matches(row, citation))),
  );
  return retainUnderstand(
    {
      status: "ready",
      quote,
      claims: scoped,
      evidence: request.evidence.map(({ id, revision }) => ({ id, revision })),
      range: {
        selected,
        cutoff,
        cutoffAtMs: request.cutoffAtMs,
        targetLanguage,
        omitted: request.omitted || scoped.length !== claims.length,
        uncertain: request.uncertain,
      },
    },
    snapshot,
  );
}

const unavailable: UnderstandView = {
  status: "unavailable",
  reason: "Evidence unavailable · H history",
};

export function retainUnderstand(view: UnderstandView, snapshot: CaptionSnapshot): UnderstandView {
  if (view.status !== "ready") return view;
  if (!catchUpSource(snapshot, view.range.selected)) return unavailable;
  const missing = view.evidence.some((citation) => !catchUpSource(snapshot, citation));
  const uncertain =
    view.range.uncertain ||
    snapshot.gaps > 0 ||
    evictionUncertain(snapshot, view.range.selected) ||
    missing;
  const claims = view.claims.filter(
    (claim) =>
      claim.citations.every((citation) => catchUpSource(snapshot, citation) !== undefined) &&
      (!uncertain ||
        (claim.kind !== "inferred" &&
          claim.citations.every((citation) => matches(citation, view.range.selected)))),
  );
  if (claims.length === 0) return unavailable;
  if (
    claims.length === view.claims.length &&
    uncertain === view.range.uncertain &&
    (!missing || view.range.omitted)
  )
    return view;
  return {
    ...view,
    claims,
    range: {
      ...view.range,
      uncertain,
      omitted: view.range.omitted || missing || claims.length !== view.claims.length,
    },
  };
}

export type UnderstandSession = ReturnType<typeof createUnderstandSession>;

export function createUnderstandSession(
  sessionId: string,
  targetLanguage: string | undefined,
  snapshot: () => CaptionSnapshot,
  operation: UnderstandOperation,
  slot: AssistanceSlot,
) {
  let generation = 0;
  return {
    request(selected: CatchUpPosition, publish: (view: UnderstandView) => void): UnderstandView {
      if (targetLanguage === undefined)
        return { status: "unavailable", reason: "Explanation language unavailable · H history" };
      if (slot.ended) return { status: "unavailable", reason: "Session ended" };
      if (slot.busy) {
        slot.cancel();
        return { status: "unavailable", reason: "Assistance is still settling" };
      }
      const request = captureUnderstand(
        sessionId,
        ++generation,
        targetLanguage,
        selected,
        snapshot(),
      );
      if (!request) return unavailable;
      slot.start(
        (signal) => operation(request, signal),
        (outcome) => {
          publish(
            outcome.type === "result"
              ? (readUnderstand(request, outcome.value, snapshot()) ?? unavailable)
              : {
                  status: "unavailable",
                  reason: outcome.type === "failed" ? "Understand failed" : "Understand timed out",
                },
          );
        },
      );
      return { status: "pending", range: request };
    },
    cancel: slot.cancel,
  };
}

export function understandCitations(
  view: Extract<UnderstandView, { status: "ready" }>,
): CatchUpCitation[] {
  const { id, revision } = view.range.selected;
  const citations = [{ id, revision }];
  for (const claim of view.claims) {
    for (const citation of claim.citations) {
      if (!citations.some((item) => matches(item, citation))) citations.push(citation);
    }
  }
  return citations;
}
