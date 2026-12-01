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
  const timedOut = (record: ScenarioRecord) =>
    /timed out|Waktu permintaan habis/.test(record.product.reason ?? "");
  const completedInTime = respond.filter(
    (record) => record.product.publishedAtMs !== undefined && !timedOut(record),
  );
  const replies = respond.filter(
    (record) => record.product.status === "ready" && record.answer.outcome !== "needs-user-input",
  );
  const published = scenarios.filter((record) => record.product.visibleMs !== undefined);
  const abstained = (record: ScenarioRecord) =>
    !record.answer.accepted ||
    record.answer.outcome === "needs-user-input" ||
    (record.answer.claims !== undefined &&
      record.answer.claims.length > 0 &&
      record.answer.claims.every((claim) => claim.label === "unknown"));
  return {
    latencyMs: {
      translation: latencyDistribution(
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
    productTimeouts: rate(scenarios.filter(timedOut).length, scenarios.length),
    staleBeforePublication: rate(
      completedInTime.filter((record) => record.product.status === "stale").length,
      completedInTime.length,
    ),
    replyWithdrawal: rate(
      replies.filter((record) => record.product.withdrawnAtMs !== undefined).length,
      replies.length,
    ),
    replyVisibleMs: distribution(replies.flatMap((record) => record.product.visibleMs ?? [])),
    newerSpeechAtPublication: rate(
      scenarios.filter((record) => record.product.newerAtPublication).length,
      scenarios.filter((record) => record.product.publishedAtMs !== undefined).length,
    ),
    usefulReadingWindow: {
      visibleMs: distribution(published.flatMap((record) => record.product.visibleMs ?? [])),
      readingNeededMs: distribution(
        published.flatMap((record) => record.product.readingNeededMs ?? []),
      ),
      withdrawnBeforeRead: rate(
        published.filter(
          (record) =>
            !record.product.visibleCensored &&
            (record.product.visibleMs ?? 0) < (record.product.readingNeededMs ?? 0),
        ).length,
        published.length,
      ),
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
