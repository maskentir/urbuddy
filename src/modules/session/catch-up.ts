import { z } from "zod";

import type { Caption, CaptionSnapshot } from "./captions.js";

const MAX_EVIDENCE_BYTES = 24 * 1024;
const sectionOrder = { changes: 0, state: 1, open: 2 };
const citationSchema = z.strictObject({
  id: z.string().min(1),
  revision: z.number().int().nonnegative(),
});
const positionSchema = citationSchema.extend({
  sequence: z.number().int().nonnegative(),
  atMs: z.number().nonnegative(),
});
const claimSchema = z.strictObject({
  section: z.enum(["changes", "state", "open"]),
  text: z.string().trim().min(1).max(640),
  citations: z.array(citationSchema).min(1).max(6),
});
const recapSchema = z.strictObject({
  sessionId: z.string(),
  generation: z.number().int().positive(),
  targetLanguage: z.string().min(1),
  anchor: positionSchema,
  cutoff: positionSchema,
  partial: z.boolean(),
  claims: z.array(claimSchema).max(6),
});

export type CatchUpCitation = z.infer<typeof citationSchema>;
export type CatchUpPosition = z.infer<typeof positionSchema>;
export type CatchUpClaim = z.infer<typeof claimSchema>;

export interface CatchUpRequest {
  readonly sessionId: string;
  readonly generation: number;
  readonly targetLanguage: string;
  readonly anchor: CatchUpPosition;
  readonly cutoff: CatchUpPosition;
  readonly partial: boolean;
  readonly uncertain: boolean;
  readonly evidence: readonly (CatchUpPosition & { readonly text: string })[];
}

export type CatchUpOperation = (request: CatchUpRequest, signal: AbortSignal) => Promise<unknown>;

export function catchUpPosition(row: Caption): CatchUpPosition | undefined {
  const finalized = row.finalized;
  return row.final && finalized !== undefined
    ? { id: row.id, revision: row.revision, ...finalized }
    : undefined;
}

function matches(left: CatchUpCitation, right: CatchUpCitation): boolean {
  return left.id === right.id && left.revision === right.revision;
}

export function catchUpSource(
  snapshot: CaptionSnapshot,
  citation: CatchUpCitation,
): Caption | undefined {
  return snapshot.rows.find((row) => row.final && matches(row, citation));
}

export function captureCatchUp(
  sessionId: string,
  generation: number,
  targetLanguage: string,
  anchor: CatchUpPosition,
  snapshot: CaptionSnapshot,
): CatchUpRequest | undefined {
  const finals = snapshot.rows
    .flatMap((row) => {
      const position = catchUpPosition(row);
      return position !== undefined && position.sequence > anchor.sequence
        ? [{ ...position, text: row.text }]
        : [];
    })
    .sort((left, right) => left.sequence - right.sequence);
  const evidence: typeof finals = [];
  let bytes = 2;
  for (const row of finals.toReversed()) {
    bytes += Buffer.byteLength(JSON.stringify(row)) + Number(evidence.length > 0);
    if (bytes > MAX_EVIDENCE_BYTES) break;
    evidence.unshift(row);
  }
  const latest = evidence.at(-1);
  if (latest === undefined) return undefined;
  const { id, revision, sequence, atMs } = latest;
  return {
    sessionId,
    generation,
    targetLanguage,
    anchor,
    cutoff: { id, revision, sequence, atMs },
    partial:
      !catchUpSource(snapshot, anchor) ||
      (snapshot.highestEvictedFinalSequence ?? -1) > anchor.sequence ||
      evidence.length < finals.length,
    uncertain: snapshot.gaps > 0,
    evidence,
  };
}

export function readCatchUp(request: CatchUpRequest, value: unknown, snapshot: CaptionSnapshot) {
  const parsed = recapSchema.safeParse(value);
  if (!parsed.success) return undefined;
  const { sessionId, generation, targetLanguage, anchor, cutoff, partial, claims } = parsed.data;
  if (
    sessionId !== request.sessionId ||
    generation !== request.generation ||
    targetLanguage !== request.targetLanguage ||
    !samePosition(anchor, request.anchor) ||
    !samePosition(cutoff, request.cutoff)
  )
    return undefined;

  const eligible = claims.filter(({ citations }) =>
    citations.every(
      (citation) =>
        request.evidence.some((row) => matches(row, citation)) &&
        catchUpSource(snapshot, citation) !== undefined,
    ),
  );
  const missingEvidence =
    !catchUpSource(snapshot, request.anchor) ||
    request.evidence.some((row) => !catchUpSource(snapshot, row));
  return {
    claims: eligible.sort(
      (left, right) => sectionOrder[left.section] - sectionOrder[right.section],
    ),
    partial:
      partial ||
      request.partial ||
      missingEvidence ||
      eligible.length !== claims.length ||
      new Set(eligible.map((claim) => claim.section)).size < 3,
  };
}

function samePosition(left: CatchUpPosition, right: CatchUpPosition): boolean {
  return matches(left, right) && left.sequence === right.sequence && left.atMs === right.atMs;
}

type CatchUpRange = Omit<CatchUpRequest, "evidence" | "generation" | "sessionId"> & {
  readonly coveredFrom: number;
  readonly anchorAvailable: boolean;
};

export type CatchUpView =
  | { readonly status: "unavailable"; readonly reason: string }
  | { readonly status: "pending"; readonly range: CatchUpRange }
  | {
      readonly status: "ready";
      readonly range: CatchUpRange;
      readonly claims: readonly CatchUpClaim[];
      readonly evidence: readonly CatchUpCitation[];
    };

export interface CatchUpSession {
  request(anchor: CatchUpPosition, publish: (view: CatchUpView) => void): CatchUpView;
  cancel(): void;
  close(): Promise<boolean>;
}

const CATCH_UP_DEADLINE_MS = 3_000;

export function createCatchUpSession(
  sessionId: string,
  targetLanguage: string,
  snapshot: () => CaptionSnapshot,
  operation: CatchUpOperation,
  sessionSignal: AbortSignal,
): CatchUpSession {
  let generation = 0;
  let active:
    | {
        readonly controller: AbortController;
        readonly drained: Promise<boolean>;
      }
    | undefined;

  return {
    request(anchor, publish) {
      if (sessionSignal.aborted) return { status: "unavailable", reason: "Session ended" };
      if (active !== undefined) {
        active.controller.abort();
        return { status: "unavailable", reason: "Catch Up is still settling" };
      }
      const current = snapshot();
      const request = captureCatchUp(sessionId, ++generation, targetLanguage, anchor, current);
      const first = request?.evidence[0];
      if (request === undefined || first === undefined) {
        return {
          status: "unavailable",
          reason: catchUpSource(current, anchor)
            ? "No usable newer evidence · H history"
            : "Mark unavailable · H history",
        };
      }
      const range = {
        anchor,
        cutoff: request.cutoff,
        coveredFrom: first.atMs,
        targetLanguage,
        anchorAvailable: catchUpSource(current, anchor) !== undefined,
        partial: request.partial,
        uncertain: request.uncertain,
      };
      const controller = new AbortController();
      const deadline = AbortSignal.timeout(CATCH_UP_DEADLINE_MS);
      const signal = AbortSignal.any([controller.signal, deadline, sessionSignal]);
      const completion = Promise.withResolvers<boolean>();
      const onTimeout = () => {
        completion.resolve(false);
        if (!controller.signal.aborted && !sessionSignal.aborted) {
          publish({ status: "unavailable", reason: "Catch Up timed out · H history" });
        }
      };
      deadline.addEventListener("abort", onTimeout, { once: true });
      active = { controller, drained: completion.promise };
      void Promise.resolve().then(async () => {
        let value: unknown;
        try {
          signal.throwIfAborted();
          value = await operation(request, signal);
        } catch {
          if (!signal.aborted)
            publish({ status: "unavailable", reason: "Catch Up failed · H history" });
          return;
        } finally {
          active = undefined;
          deadline.removeEventListener("abort", onTimeout);
          completion.resolve(true);
        }
        if (signal.aborted) return;
        const result = readCatchUp(request, value, snapshot());
        publish(
          result !== undefined && result.claims.length > 0
            ? {
                status: "ready",
                range: { ...range, partial: result.partial },
                claims: result.claims,
                evidence: request.evidence.map(({ id, revision }) => ({ id, revision })),
              }
            : { status: "unavailable", reason: "Insufficient verified evidence · H history" },
        );
      });
      return { status: "pending", range };
    },
    cancel() {
      active?.controller.abort();
    },
    async close() {
      active?.controller.abort();
      return await (active?.drained ?? true);
    },
  };
}

export function retainCatchUp(view: CatchUpView, snapshot: CaptionSnapshot): CatchUpView {
  if (view.status !== "ready") return view;
  const revisions = new Map(
    snapshot.rows.filter((row) => row.final).map((row) => [row.id, row.revision]),
  );
  const current = (citation: CatchUpCitation): boolean =>
    revisions.get(citation.id) === citation.revision;
  const claims = view.claims.filter((claim) => claim.citations.every(current));
  const anchorAvailable = current(view.range.anchor);
  const partial =
    view.range.partial || !anchorAvailable || view.evidence.some((citation) => !current(citation));
  if (
    claims.length === view.claims.length &&
    partial === view.range.partial &&
    anchorAvailable === view.range.anchorAvailable
  )
    return view;
  if (claims.length === 0) {
    return { status: "unavailable", reason: "Cited evidence unavailable · H history" };
  }
  return { ...view, claims, range: { ...view.range, anchorAvailable, partial: true } };
}
