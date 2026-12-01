import { setTimeout as delay } from "node:timers/promises";

import { createAssistanceSlot } from "../../../src/modules/session/assistance.js";
import { CaptionHistory, type CaptionSnapshot } from "../../../src/modules/session/captions.js";
import {
  catchUpPosition,
  createCatchUpSession,
  readCatchUp,
  retainCatchUp,
  type CatchUpPosition,
  type CatchUpRequest,
  type CatchUpView,
} from "../../../src/modules/session/catch-up.js";
import {
  createRespondSession,
  readRespond,
  retainRespond,
  type RespondOperation,
  type RespondView,
} from "../../../src/modules/session/respond.js";
import {
  createUnderstandSession,
  readUnderstand,
  retainUnderstand,
  type UnderstandOperation,
  type UnderstandView,
} from "../../../src/modules/session/understand.js";

import type { AuthoredFinal, ScenarioCase } from "./assistance-corpus.js";
import type { AssistanceCapability, Invocation } from "./assistance-operation.js";

export const READING_WORDS_PER_SECOND = 4;
/**
 * [correctness] Observation ends this long after the later of the last
 * authored final and the slot settling, so an answer that arrives after the
 * speech ends is still observed instead of being cut off.
 */
const SCENARIO_TAIL_MS = 1_000;

type AssistanceView = CatchUpView | UnderstandView | RespondView;
export type Invoke = (
  capability: AssistanceCapability,
  request: unknown,
  signal: AbortSignal,
) => Promise<Invocation>;

export interface ScoredAnswer {
  readonly accepted: boolean;
  readonly outcome?: string;
  readonly reply?: string;
  readonly explanation?: string;
  readonly quote?: string;
  readonly claims?: readonly {
    readonly label: string;
    readonly text: string;
    readonly citations: readonly string[];
  }[];
  readonly citations: readonly string[];
}

export interface ProductLifecycle {
  readonly status: AssistanceView["status"] | "none";
  readonly reason?: string;
  readonly publishedAtMs?: number;
  readonly finalsDuringInference: number;
  readonly newerAtPublication: boolean;
  readonly withdrawnAtMs?: number;
  readonly visibleMs?: number;
  readonly visibleCensored: boolean;
  readonly readingNeededMs?: number;
}

export interface ScenarioRecord {
  readonly caseId: string;
  readonly capability: AssistanceCapability;
  readonly invocation?: Invocation;
  readonly answer: ScoredAnswer;
  readonly product: ProductLifecycle;
  readonly timeline: readonly { readonly atMs: number; readonly event: string }[];
}

const words = (text: string): number => text.split(/\s+/).filter(Boolean).length;
const ids = (citations: readonly { readonly id: string }[]): string[] =>
  citations.map(({ id }) => id);

function readingNeededMs(view: AssistanceView): number | undefined {
  if (view.status !== "ready") return undefined;
  const text =
    "claims" in view
      ? [...("quote" in view ? [view.quote] : []), ...view.claims.map((claim) => claim.text)]
      : [view.outcome === "needs-user-input" ? "" : view.reply, view.explanation];
  return Math.round((words(text.join(" ")) / READING_WORDS_PER_SECOND) * 1_000);
}

function retainer(capability: AssistanceCapability) {
  return (view: AssistanceView, snapshot: CaptionSnapshot): AssistanceView => {
    if (capability === "respond" && "selected" in view && !("range" in view))
      return retainRespond(view, snapshot);
    if (capability === "understand" && view.status === "ready" && "quote" in view)
      return retainUnderstand(view, snapshot);
    if (
      capability === "catch-up" &&
      view.status === "ready" &&
      !("quote" in view) &&
      "range" in view &&
      "anchor" in view.range
    )
      return retainCatchUp(view, snapshot);
    return view;
  };
}

function score(
  capability: AssistanceCapability,
  request: unknown,
  value: unknown,
  snapshot: CaptionSnapshot,
): ScoredAnswer {
  switch (capability) {
    case "catch-up": {
      const read = readCatchUp(request as CatchUpRequest, value, snapshot);
      return read === undefined
        ? { accepted: false, citations: [] }
        : {
            accepted: true,
            outcome: read.claims.length > 0 ? "recap" : "abstain",
            claims: read.claims.map((claim) => ({
              label: claim.section,
              text: claim.text,
              citations: ids(claim.citations),
            })),
            citations: [...new Set(read.claims.flatMap((claim) => ids(claim.citations)))],
          };
    }
    case "understand": {
      const read = readUnderstand(request as Parameters<typeof readUnderstand>[0], value, snapshot);
      return read?.status !== "ready"
        ? { accepted: false, citations: [] }
        : {
            accepted: true,
            outcome: "explain",
            quote: read.quote,
            claims: read.claims.map((claim) => ({
              label: claim.kind,
              text: claim.text,
              citations: ids(claim.citations),
            })),
            citations: [...new Set(read.claims.flatMap((claim) => ids(claim.citations)))],
          };
    }
    case "respond": {
      const read = readRespond(request as Parameters<typeof readRespond>[0], value, snapshot);
      return read.status !== "ready"
        ? { accepted: false, outcome: "abstain", citations: [] }
        : {
            accepted: true,
            outcome: read.outcome,
            ...(read.outcome === "needs-user-input" ? {} : { reply: read.reply }),
            explanation: read.explanation,
            citations: ids(read.citations),
          };
    }
  }
}

/**
 * [correctness] Runs one authored case through the production assistance
 * session, slot, validation, and retention code. The model call itself is
 * decoupled from the slot's three-second deadline so the actual inference
 * latency is measured even when the product times out: the slot observes a
 * cooperative cancellation, while the measured call settles on the adapter's
 * own timeout. Accuracy is scored on the answer against the evidence frozen at
 * request time; the product lifecycle is reported separately.
 *
 * [correctness] `timeScale` replays the case faster or slower in wall time
 * and reports every time in case time. The production slot's deadline is a
 * fixed wall-clock 3 s, and the sessions' freshness rules depend only on the
 * order of deadline, model result, and finals, so a scale of 3000 / D
 * evaluates a deadline of D ms without changing production code.
 */
export async function runScenario(
  entry: ScenarioCase,
  targetLanguage: string,
  invoke: Invoke,
  runSignal: AbortSignal,
  timeScale = 1,
): Promise<ScenarioRecord> {
  const history = new CaptionHistory(false);
  let sequence = 0;
  const admit = (row: AuthoredFinal): void =>
    history.accept(
      {
        type: "applied",
        sessionId: entry.id,
        streamId: "main",
        seq: ++sequence,
        utteranceId: row.id,
        revision: 1,
        kind: "final",
        text: row.text,
      },
      row.atMs,
    );
  for (const row of entry.finals) admit(row);
  const snapshot = (): CaptionSnapshot => history.snapshot();
  const anchorId = entry.capability === "catch-up" ? entry.mark : entry.selected;
  const anchorRow = snapshot().rows.find((row) => row.id === anchorId);
  const anchor: CatchUpPosition | undefined =
    anchorRow === undefined ? undefined : catchUpPosition(anchorRow);
  if (anchor === undefined) throw new Error(`${entry.id}: anchor ${anchorId} is not final`);

  const started = performance.now();
  const at = (): number => Math.round((performance.now() - started) / timeScale);
  const timeline: { atMs: number; event: string }[] = [];
  const session = new AbortController();
  const slot = createAssistanceSlot(session.signal);
  let measured: Promise<Invocation> | undefined;
  let scored: ScoredAnswer = { accepted: false, citations: [] };

  const operation = (request: unknown, signal: AbortSignal): Promise<unknown> => {
    const frozen = snapshot();
    timeline.push({ atMs: at(), event: "request sent" });
    measured = invoke(entry.capability, request, runSignal).then((invocation) => {
      timeline.push({ atMs: at(), event: `model ${invocation.status}` });
      if (invocation.status === "completed")
        scored = score(entry.capability, request, invocation.value, frozen);
      return invocation;
    });
    const { promise, resolve, reject } = Promise.withResolvers<unknown>();
    signal.addEventListener("abort", () => reject(signal.reason), { once: true });
    void measured.then((invocation) =>
      invocation.status === "completed"
        ? resolve(invocation.value)
        : reject(new Error(invocation.status)),
    );
    return promise;
  };

  let view: AssistanceView | undefined;
  let ready: AssistanceView | undefined;
  let publishedAtMs: number | undefined;
  let finalsDuringInference = 0;
  let withdrawnAtMs: number | undefined;
  const retain = retainer(entry.capability);
  const settled = Promise.withResolvers<void>();
  runSignal.addEventListener("abort", () => settled.resolve(), { once: true });
  const publish = (next: AssistanceView): void => {
    settled.resolve();
    publishedAtMs = at();
    view = next;
    if (next.status === "ready") ready = next;
    timeline.push({
      atMs: publishedAtMs,
      event: `published ${next.status}${"reason" in next ? ` (${next.reason})` : ""}`,
    });
  };
  const initial =
    entry.capability === "catch-up"
      ? createCatchUpSession(
          entry.id,
          targetLanguage,
          snapshot,
          operation,
          session.signal,
          slot,
        ).request(anchor, publish)
      : entry.capability === "understand"
        ? createUnderstandSession(
            entry.id,
            targetLanguage,
            snapshot,
            operation as UnderstandOperation,
            slot,
          ).request(anchor, publish)
        : createRespondSession(entry.id, snapshot, operation as RespondOperation, slot).request(
            anchor,
            publish,
          );
  if (initial.status !== "pending") publish(initial);

  for (const row of entry.following) {
    const wait = (row.atMs - entry.requestAtMs - at()) * timeScale;
    if (wait > 0) await delay(wait, undefined, { signal: runSignal });
    admit(row);
    timeline.push({ atMs: at(), event: `final ${row.id}` });
    if (publishedAtMs === undefined) finalsDuringInference += 1;
    if (view !== undefined && withdrawnAtMs === undefined) {
      const kept = retain(view, snapshot());
      if (kept.status !== "ready" && view.status === "ready") {
        withdrawnAtMs = at();
        timeline.push({ atMs: withdrawnAtMs, event: `withdrawn to ${kept.status}` });
      }
      view = kept;
    }
  }
  await settled.promise;
  await delay(SCENARIO_TAIL_MS * timeScale, undefined, { signal: runSignal });
  const endedAtMs = at();
  const invocation = await measured;
  session.abort();
  await slot.close();

  const shown = ready ?? view;
  const readingNeeded = ready === undefined ? undefined : readingNeededMs(ready);
  const product: ProductLifecycle = {
    status: shown?.status ?? "none",
    ...(shown !== undefined && "reason" in shown ? { reason: shown.reason } : {}),
    ...(publishedAtMs === undefined ? {} : { publishedAtMs }),
    finalsDuringInference,
    newerAtPublication: publishedAtMs !== undefined && finalsDuringInference > 0,
    ...(withdrawnAtMs === undefined ? {} : { withdrawnAtMs }),
    ...(publishedAtMs !== undefined && ready !== undefined
      ? { visibleMs: (withdrawnAtMs ?? endedAtMs) - publishedAtMs }
      : {}),
    visibleCensored: withdrawnAtMs === undefined,
    ...(readingNeeded === undefined ? {} : { readingNeededMs: readingNeeded }),
  };
  return {
    caseId: entry.id,
    capability: entry.capability,
    ...(invocation === undefined ? {} : { invocation }),
    answer: scored,
    product,
    timeline,
  };
}
