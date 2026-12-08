import type { AssistanceCorpus, ScenarioCase } from "./assistance-corpus.js";
import { estimateCostUsd } from "./translation-budget.js";

export interface ProbeArm {
  readonly id: string;
  readonly model: string;
  readonly streaming: boolean;
}

export const PROBE_ARMS: readonly ProbeArm[] = [
  { id: "terra-nonstream", model: "gpt-6.1-terra", streaming: false },
  { id: "terra-stream", model: "gpt-6.1-terra", streaming: true },
  { id: "luna-nonstream", model: "gpt-6-luna", streaming: false },
  { id: "luna-stream", model: "gpt-6-luna", streaming: true },
];

export const PROBE_CASES_PER_CAPABILITY = 2;
export const PROBE_CAPABILITIES = ["catch-up", "understand", "respond"] as const;
export const PROBE_MAX_INPUT_BYTES = 16_000;
export const PROBE_MAX_OUTPUT_TOKENS = 1_024;
export const PROBE_MAX_REQUESTS_CEILING = 32;

const FRAMING_ALLOWANCE_BYTES = 2_048;
const ESTIMATED_BYTES_PER_TOKEN = 4;

export function selectProbeCases(corpus: AssistanceCorpus): readonly ScenarioCase[] {
  const selected: ScenarioCase[] = [];
  for (const capability of PROBE_CAPABILITIES) {
    const matches = corpus.cases.filter(
      (entry): entry is ScenarioCase => entry.capability === capability,
    );
    if (matches.length < PROBE_CASES_PER_CAPABILITY) {
      throw new Error(
        `the corpus has ${matches.length} ${capability} cases; the probe needs ${PROBE_CASES_PER_CAPABILITY}`,
      );
    }
    selected.push(...matches.slice(0, PROBE_CASES_PER_CAPABILITY));
  }
  return selected;
}

export function probeRequestCount(
  arms: readonly ProbeArm[],
  cases: readonly ScenarioCase[],
): number {
  return arms.length * cases.length;
}

export function probeEstimateUsd(
  arms: readonly ProbeArm[],
  requests: number,
  maxInputBytes: number,
  maxOutputTokens: number,
): number {
  const inputTokens = Math.ceil(
    (requests * (maxInputBytes + FRAMING_ALLOWANCE_BYTES)) / ESTIMATED_BYTES_PER_TOKEN,
  );
  const outputTokens = requests * maxOutputTokens;
  const estimates = arms.map((arm) => estimateCostUsd(arm.model, inputTokens, outputTokens));
  const unknown = arms
    .filter((_arm, index) => estimates[index] === undefined)
    .map((arm) => arm.model);
  if (unknown.length > 0) {
    throw new Error(`no published rate is known for ${unknown.join(", ")}`);
  }
  const known = estimates.filter((value): value is number => value !== undefined);
  return Math.max(...known);
}

export interface ProbeScopeInput {
  readonly arms: readonly ProbeArm[];
  readonly cases: readonly ScenarioCase[];
  readonly corpus: string;
  readonly rubric: string;
  readonly prompts: string;
  readonly requests: number;
  readonly maxInputBytes: number;
  readonly maxOutputTokens: number;
  readonly estimatedCostUsd: number;
}

export function probeScope(input: ProbeScopeInput): string {
  return [
    "mode=latency-probe",
    `arms=${input.arms.map((arm) => arm.id).join(",")}`,
    `models=${input.arms.map((arm) => arm.model).join(",")}`,
    `cases=${input.cases.map((entry) => entry.id).join(",")}`,
    `corpus=${input.corpus}`,
    `rubric=${input.rubric}`,
    `prompts=${input.prompts}`,
    `maxRequests=${input.requests}`,
    `maxInputBytes=${input.maxInputBytes}`,
    `maxOutputTokens=${input.maxOutputTokens}`,
    `estimatedCostUsd=${input.estimatedCostUsd.toFixed(6)}`,
  ].join(";");
}

function at(sorted: readonly number[], index: number): number {
  const value = sorted[index];
  if (value === undefined) {
    throw new Error(`latency index ${index} is out of range`);
  }
  return value;
}

export function summarizeLatencies(values: readonly number[]): {
  readonly median: number;
  readonly p95: number;
  readonly max: number;
} {
  if (values.length === 0) {
    throw new Error("no latencies to summarize");
  }
  const sorted = [...values].sort((left, right) => left - right);
  const middle = Math.floor(sorted.length / 2);
  const median =
    sorted.length % 2 === 1
      ? at(sorted, middle)
      : (at(sorted, middle - 1) + at(sorted, middle)) / 2;
  const p95 = at(sorted, Math.max(0, Math.ceil(0.95 * sorted.length) - 1));
  return { median, p95, max: at(sorted, sorted.length - 1) };
}
