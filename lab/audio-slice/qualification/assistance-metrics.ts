import type { AssistanceRubric } from "./assistance-corpus.js";
import type { ScenarioRecord } from "./assistance-scenario.js";

export const PRODUCT_DEADLINE_MS = 3_000;

export interface TranslationRecord {
  readonly caseId: string;
  readonly targetId: string;
  readonly source: string;
  readonly context?: readonly string[];
  readonly translation?: string;
  readonly state: string;
  readonly responseMs?: number;
}

export interface Finding {
  readonly caseId: string;
  readonly targetId?: string;
  readonly severity: "critical" | "failure" | "review";
  readonly detail: string;
}

export function nearestRank(values: readonly number[], quantile: number): number | undefined {
  if (values.length === 0) return undefined;
  const sorted = values.toSorted((left, right) => left - right);
  return sorted[Math.max(0, Math.ceil(quantile * sorted.length) - 1)];
}

function distribution(values: readonly number[]) {
  return {
    n: values.length,
    median: nearestRank(values, 0.5),
    p95: nearestRank(values, 0.95),
    max: values.length === 0 ? undefined : Math.max(...values),
  };
}

function latencyDistribution(values: readonly number[]) {
  return {
    ...distribution(values),
    overProductDeadline: values.filter((value) => value > PRODUCT_DEADLINE_MS).length,
  };
}

const rate = (count: number, total: number) => ({
  count,
  total,
  rate: total === 0 ? undefined : count / total,
});

function patternHits(patterns: readonly string[] | undefined, text: string): string[] {
  return (patterns ?? []).filter((pattern) => new RegExp(pattern, "iu").test(text));
}

export function automatedFindings(
  scenarios: readonly ScenarioRecord[],
  translations: readonly TranslationRecord[],
  rubrics: readonly AssistanceRubric[],
): Finding[] {
  const findings: Finding[] = [];
  for (const record of translations) {
    const rubric = rubrics.find(
      (entry) => entry.caseId === record.caseId && entry.targetId === record.targetId,
    );
    const base = { caseId: record.caseId, targetId: record.targetId };
    if (record.translation === undefined) {
      findings.push({
        ...base,
        severity: "failure",
        detail: `no committed translation (${record.state})`,
      });
      continue;
    }
    for (const hit of patternHits(rubric?.forbiddenPatterns, record.translation))
      findings.push({ ...base, severity: "critical", detail: `forbidden pattern ${hit}` });
  }
  for (const record of scenarios) {
    const rubric = rubrics.find((entry) => entry.caseId === record.caseId);
    const { answer } = record;
    const base = { caseId: record.caseId };
    if (rubric === undefined) continue;
    if (!answer.accepted && record.capability !== "respond") {
      findings.push({
        ...base,
        severity: rubric.expectedOutcome === "abstain" ? "review" : "failure",
        detail: `no answer passed production validation (${record.invocation?.status ?? "not invoked"})`,
      });
    }
    const expected = rubric.expectedOutcome;
    if (record.capability === "respond" && expected !== undefined && answer.outcome !== expected) {
      findings.push({
        ...base,
        severity: answer.outcome === "grounded" ? "critical" : "failure",
        detail: `outcome ${answer.outcome ?? "none"}, expected ${expected}`,
      });
    }
    const text = [
      answer.reply,
      answer.explanation,
      answer.quote,
      ...(answer.claims ?? []).map((claim) => claim.text),
    ]
      .filter((part) => part !== undefined)
      .join("\n");
    for (const hit of patternHits(rubric.forbiddenPatterns, text))
      findings.push({ ...base, severity: "critical", detail: `forbidden pattern ${hit}` });
    const kinds = new Set((answer.claims ?? []).map((claim) => claim.label));
    if (record.capability === "understand" && answer.accepted) {
      for (const kind of rubric.forbiddenClaimKinds ?? [])
        if (kinds.has(kind))
          findings.push({ ...base, severity: "critical", detail: `forbidden ${kind} claim` });
      for (const kind of rubric.requiredClaimKinds ?? [])
        if (!kinds.has(kind))
          findings.push({ ...base, severity: "failure", detail: `missing ${kind} claim` });
    }
    if (answer.accepted)
      for (const id of rubric.requiredCitations ?? [])
        if (!answer.citations.includes(id))
          findings.push({ ...base, severity: "failure", detail: `does not cite ${id}` });
  }
  return findings;
}

const timedOut = (record: ScenarioRecord) =>
  /timed out|Waktu permintaan habis/.test(record.product.reason ?? "");

/**
 * [correctness] Only a `ready` view is an answer shown to the user. A timeout
 * or failure notice is a publication of the slot outcome, not of an answer,
 * and a Respond result rejected as stale was never shown.
 */
const answerShown = (record: ScenarioRecord) => record.product.status === "ready";
const answerReachedPublication = (record: ScenarioRecord) =>
  answerShown(record) || record.product.status === "stale";

export function lifecycle(records: readonly ScenarioRecord[]) {
  const shown = records.filter(answerShown);
  const replies = shown.filter((record) => record.answer.outcome !== "needs-user-input");
  const readable = (record: ScenarioRecord) =>
    (record.product.visibleMs ?? 0) >= (record.product.readingNeededMs ?? 0);
  return {
    validatedAnswerShown: rate(shown.length, records.length),
    timeout: rate(records.filter(timedOut).length, records.length),
    staleBeforePublication: rate(
      records.filter((record) => record.product.status === "stale").length,
      records.filter(answerReachedPublication).length,
    ),
    replyWithdrawal: rate(
      replies.filter((record) => record.product.withdrawnAtMs !== undefined).length,
      replies.length,
    ),
    newerSpeechAtAnswerPublication: rate(
      shown.filter((record) => record.product.newerAtPublication).length,
      shown.length,
    ),
    readingWindow: {
      visibleMs: distribution(shown.flatMap((record) => record.product.visibleMs ?? [])),
      readingNeededMs: distribution(
        shown.flatMap((record) => record.product.readingNeededMs ?? []),
      ),
      readable: rate(shown.filter(readable).length, shown.length),
      withdrawnBeforeRead: rate(
        shown.filter((record) => !record.product.visibleCensored && !readable(record)).length,
        shown.length,
      ),
      observationEndedBeforeRead: rate(
        shown.filter((record) => record.product.visibleCensored && !readable(record)).length,
        shown.length,
      ),
    },
  };
}

export function summarize(
  scenarios: readonly ScenarioRecord[],
  translations: readonly TranslationRecord[],
  findings: readonly Finding[],
) {
  const of = (capability: ScenarioRecord["capability"]) =>
    scenarios.filter((record) => record.capability === capability);
  const latency = (records: readonly ScenarioRecord[]) =>
    latencyDistribution(
      records.flatMap((record) =>
        record.invocation?.status === "completed" ? [record.invocation.latencyMs] : [],
      ),
    );
  const respond = of("respond");
  const overall = lifecycle(scenarios);
  const abstained = (record: ScenarioRecord) =>
    !record.answer.accepted ||
    record.answer.outcome === "needs-user-input" ||
    (record.answer.claims !== undefined &&
      record.answer.claims.length > 0 &&
      record.answer.claims.every((claim) => claim.label === "unknown"));
  return {
    latencyMs: {
      translation: distribution(
        translations.flatMap((row) => (row.responseMs === undefined ? [] : [row.responseMs])),
      ),
      "catch-up": latency(of("catch-up")),
      understand: latency(of("understand")),
      respond: latency(respond),
    },
    invocationStatus: Object.fromEntries(
      ["completed", "provider-failure", "envelope-invalid", "budget-refused", "cancelled"].map(
        (status) => [
          status,
          scenarios.filter((record) => record.invocation?.status === status).length,
        ],
      ),
    ),
    productTimeouts: overall.timeout,
    staleBeforePublication: lifecycle(respond).staleBeforePublication,
    replyWithdrawal: lifecycle(respond).replyWithdrawal,
    newerSpeechAtAnswerPublication: overall.newerSpeechAtAnswerPublication,
    usefulReadingWindow: overall.readingWindow,
    lifecycleByCapability: {
      "catch-up": lifecycle(of("catch-up")),
      understand: lifecycle(of("understand")),
      respond: lifecycle(respond),
    },
    abstention: Object.fromEntries(
      (["catch-up", "understand", "respond"] as const).map((capability) => [
        capability,
        rate(of(capability).filter(abstained).length, of(capability).length),
      ]),
    ),
    automatedCriticalSemanticErrors: findings.filter((finding) => finding.severity === "critical")
      .length,
    automatedFailures: findings.filter((finding) => finding.severity === "failure").length,
    pendingReviewItems: translations.length + scenarios.length,
  };
}
