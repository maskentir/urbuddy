import { z } from "zod";

import type { AssistanceSlot } from "./assistance.js";
import type { CaptionSnapshot } from "./captions.js";
import {
  catchUpSource,
  citationSchema,
  matches,
  positionSchema,
  samePosition,
  type CatchUpCitation,
  type CatchUpPosition,
} from "./catch-up.js";
import { captureNearbyEvidence } from "./nearby-evidence.js";

const scope = {
  sessionId: z.string(),
  generation: z.number().int().positive(),
  selected: positionSchema,
  cutoff: z.number().int().nonnegative(),
  explanation: z.string().trim().min(1).max(240),
  citations: z.array(citationSchema).min(1).max(6),
};
const reply = z
  .string()
  .trim()
  .min(1)
  .max(160)
  .refine((text) => !/\b(?:i|me|my|mine|myself|we|us|our|ours|ourselves)\b/iu.test(text));
const resultSchema = z.discriminatedUnion("outcome", [
  z.strictObject({ ...scope, outcome: z.enum(["grounded", "clarification"]), reply }),
  z.strictObject({ ...scope, outcome: z.literal("needs-user-input") }),
]);

interface RespondRange {
  readonly selected: CatchUpPosition;
  readonly cutoff: number;
  readonly gaps: number;
  readonly evidence: readonly CatchUpCitation[];
}
interface RespondRequest extends RespondRange {
  readonly sessionId: string;
  readonly generation: number;
  readonly evidence: readonly (CatchUpPosition & { readonly text: string })[];
  readonly omitted: boolean;
  readonly uncertain: boolean;
}
export type RespondOperation = (request: RespondRequest, signal: AbortSignal) => Promise<unknown>;

type RespondAnswer =
  | { readonly outcome: "grounded" | "clarification"; readonly reply: string }
  | { readonly outcome: "needs-user-input" };
export type RespondView =
  | {
      readonly status: "unavailable" | "stale";
      readonly selected: CatchUpPosition;
      readonly reason: string;
    }
  | ({ readonly status: "pending" } & RespondRange)
  | ({
      readonly status: "ready";
      readonly explanation: string;
      readonly citations: readonly CatchUpCitation[];
      readonly omitted: boolean;
      readonly uncertain: boolean;
    } & RespondRange &
      RespondAnswer);

function latestFinal(snapshot: CaptionSnapshot): number {
  return Math.max(
    snapshot.highestEvictedFinalSequence ?? -1,
    ...snapshot.rows.map((row) => row.finalized?.sequence ?? -1),
  );
}

export function captureRespond(
  sessionId: string,
  generation: number,
  selected: CatchUpPosition,
  snapshot: CaptionSnapshot,
): RespondRequest | undefined {
  const context = captureNearbyEvidence(selected, snapshot, "through-cutoff");
  if (!context) return undefined;
  const cutoff = latestFinal(snapshot);
  return {
    sessionId,
    generation,
    selected,
    cutoff,
    gaps: snapshot.gaps,
    evidence: context.evidence,
    omitted: context.omitted,
    uncertain: context.uncertain || context.evidence.at(-1)?.sequence !== cutoff,
  };
}

function isStale(range: RespondRange, snapshot: CaptionSnapshot): boolean {
  return (
    latestFinal(snapshot) > range.cutoff ||
    snapshot.gaps > range.gaps ||
    !catchUpSource(snapshot, range.selected) ||
    range.evidence.some((citation) => !catchUpSource(snapshot, citation))
  );
}

function stale(selected: CatchUpPosition): RespondView {
  return { status: "stale", selected, reason: "Konteks berubah · R untuk meminta ulang" };
}

function unavailable(
  selected: CatchUpPosition,
  reason = "Bukti tidak cukup · H riwayat",
): RespondView {
  return { status: "unavailable", selected, reason };
}

export function readRespond(
  request: RespondRequest,
  value: unknown,
  snapshot: CaptionSnapshot,
): RespondView {
  if (isStale(request, snapshot)) return stale(request.selected);
  const parsed = resultSchema.safeParse(value);
  if (!parsed.success) return unavailable(request.selected);
  const result = parsed.data;
  if (
    result.sessionId !== request.sessionId ||
    result.generation !== request.generation ||
    result.cutoff !== request.cutoff ||
    !samePosition(result.selected, request.selected) ||
    !result.citations.some((citation) => matches(citation, request.selected)) ||
    !result.citations.every((citation) => request.evidence.some((row) => matches(row, citation))) ||
    (request.uncertain && result.outcome === "grounded")
  )
    return unavailable(request.selected);
  const answer: RespondAnswer =
    result.outcome === "needs-user-input"
      ? { outcome: result.outcome }
      : { outcome: result.outcome, reply: result.reply };
  return {
    status: "ready",
    selected: request.selected,
    cutoff: request.cutoff,
    gaps: request.gaps,
    evidence: request.evidence.map(({ id, revision }) => ({ id, revision })),
    omitted: request.omitted,
    uncertain: request.uncertain,
    explanation: result.explanation,
    citations: result.citations,
    ...answer,
  };
}

export function retainRespond(view: RespondView, snapshot: CaptionSnapshot): RespondView {
  return view.status === "ready" && isStale(view, snapshot) ? stale(view.selected) : view;
}

export function respondCitations(view: RespondView): readonly CatchUpCitation[] {
  const { id, revision } = view.selected;
  return [
    { id, revision },
    ...(view.status === "ready"
      ? view.citations.filter((citation) => !matches(citation, view.selected))
      : []),
  ];
}

export type RespondSession = ReturnType<typeof createRespondSession>;

export function createRespondSession(
  sessionId: string,
  snapshot: () => CaptionSnapshot,
  operation: RespondOperation,
  slot: AssistanceSlot,
) {
  let generation = 0;
  return {
    request(selected: CatchUpPosition, publish: (view: RespondView) => void): RespondView {
      if (slot.ended) return unavailable(selected, "Sesi sudah berakhir");
      if (slot.busy) {
        slot.cancel();
        return unavailable(selected, "Permintaan sebelumnya belum selesai");
      }
      const request = captureRespond(sessionId, ++generation, selected, snapshot());
      if (!request) return unavailable(selected);
      slot.start(
        (signal) => operation(request, signal),
        (outcome) => {
          const current = snapshot();
          publish(
            outcome.type === "result"
              ? readRespond(request, outcome.value, current)
              : isStale(request, current)
                ? stale(selected)
                : unavailable(
                    selected,
                    outcome.type === "timed-out" ? "Waktu permintaan habis" : "Permintaan gagal",
                  ),
          );
        },
      );
      return { status: "pending", ...request };
    },
    cancel: slot.cancel,
  };
}
