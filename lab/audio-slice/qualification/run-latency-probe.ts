import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

import { formatError, isAppError } from "@kernel/errors";

import {
  createTranslationProviderFromEnv,
  resolveTranslationEndpoint,
  TRANSLATE_API_KEY_ENV,
  TRANSLATE_ENDPOINT_ENV,
} from "../../../src/adapters/translation/openai.js";
import { loadOperationEnvironment } from "../../../src/modules/config/environment.js";
import type { TranslationProvider } from "../../../src/modules/language/translation.js";

import {
  loadAssistanceInputs,
  type AssistancePrompts,
  type ScenarioCase,
} from "./assistance-corpus.js";
import { ASSISTANCE_LEDGER_LIMITS, ASSISTANCE_LEDGER_PATHS } from "./assistance-ledger-policy.js";
import { reserveAttempt } from "./assistance-ledger.js";
import {
  invokeAssistance,
  LANGUAGE_ENVIRONMENT_OVERRIDES,
  PINNED_LANGUAGES,
  recordSentRequests,
  usageTotals,
  type AssistanceCapability,
  type SentRequest,
  type UsageTotals,
} from "./assistance-operation.js";
import { runScenario, type ScenarioRecord } from "./assistance-scenario.js";
import { startAssistanceStub } from "./assistance-stub.js";
import {
  PROBE_ARMS,
  PROBE_MAX_INPUT_BYTES,
  PROBE_MAX_OUTPUT_TOKENS,
  PROBE_MAX_REQUESTS_CEILING,
  probeEstimateUsd,
  probeRequestCount,
  probeScope,
  selectProbeCases,
  summarizeLatencies,
  type ProbeArm,
} from "./latency-probe.js";
import {
  createStreamingProbeProvider,
  tracingEnvironmentRefusal,
  type ProbeMeasurement,
} from "./latency-provider.js";
import {
  createBudgetedProvider,
  estimateCostUsd,
  type BudgetRefusal,
} from "./translation-budget.js";

const HELP = `urbuddy assistance latency probe (no audio, no Muse)

  pnpm lab:assistance-latency --dry-run
  pnpm lab:assistance-latency --owner-authorized \\
    --authorization <reference> --authorization-scope '<printed scope>'

Measures time to first token and full-response latency for four configurations
on a fixed subset of the frozen corpus. --dry-run uses loopback stubs and never
leaves the machine. The probe establishes no accuracy claim.`;

const here = fileURLToPath(new URL(".", import.meta.url));
const RESULTS_DIR = join(here, "..", "..", "..", "evaluation", "assistance", "latency");

const { values } = parseArgs({
  options: {
    help: { type: "boolean" },
    "dry-run": { type: "boolean" },
    "env-file": { type: "string" },
    "owner-authorized": { type: "boolean" },
    authorization: { type: "string" },
    "authorization-scope": { type: "string" },
  },
});

if (values.help === true) {
  process.stdout.write(`${HELP}\n`);
  process.exit(0);
}

function fail(message: string): never {
  process.stdout.write(`${message}\nNo provider request was issued.\n`);
  process.exit(2);
}

const { prompts, corpus, rubric } = loadAssistanceInputs();
const cases: readonly ScenarioCase[] = selectProbeCases(corpus.value);
const requests = probeRequestCount(PROBE_ARMS, cases);
if (requests > PROBE_MAX_REQUESTS_CEILING) {
  fail(`${requests} requests exceed the probe ceiling of ${PROBE_MAX_REQUESTS_CEILING}.`);
}
const estimatedCostUsd = probeEstimateUsd(
  PROBE_ARMS,
  requests,
  PROBE_MAX_INPUT_BYTES,
  PROBE_MAX_OUTPUT_TOKENS,
);
const requiredScope = probeScope({
  arms: PROBE_ARMS,
  cases,
  corpus: corpus.sha256,
  rubric: rubric.sha256,
  prompts: prompts.sha256,
  requests,
  maxInputBytes: PROBE_MAX_INPUT_BYTES,
  maxOutputTokens: PROBE_MAX_OUTPUT_TOKENS,
  estimatedCostUsd,
});

process.stdout.write(
  `assistance latency probe preflight\n` +
    `  arms: ${PROBE_ARMS.map((arm) => `${arm.id} (${arm.model}, ${arm.streaming ? "streaming" : "non-streaming"})`).join(", ")}\n` +
    `  cases: ${cases.map((entry) => entry.id).join(", ")} from corpus sha256=${corpus.sha256}\n` +
    `  requests: ${requests} (${cases.length} cases x ${PROBE_ARMS.length} arms); ${PROBE_MAX_INPUT_BYTES} serialized input bytes ` +
    `per request; ${PROBE_MAX_OUTPUT_TOKENS} output tokens per request\n` +
    `  estimated cost: USD ${estimatedCostUsd.toFixed(6)} at the worst published rate across the arms; an estimate, not a guaranteed upper billing bound\n` +
    `  egress: https://api.openai.com/v1/chat/completions only, through the destination pin; payload is the frozen synthetic corpus ` +
    `text and the frozen prompts; no audio, no Muse, no private data; provider retention is not contractually verified\n` +
    `  product deadline: 3000 ms assistance slot, unchanged; the probe measures latency beyond it\n` +
    `  required authorization scope: ${requiredScope}\n`,
);

interface PreparedArm {
  readonly arm: ProbeArm;
  readonly provider: TranslationProvider;
  readonly sent: readonly SentRequest[];
  readonly refusals: readonly BudgetRefusal[];
  readonly measurements: readonly ProbeMeasurement[];
}

function prepareArm(
  arm: ProbeArm,
  provider: TranslationProvider,
  measurements: readonly ProbeMeasurement[],
): PreparedArm {
  const recorded = recordSentRequests(provider);
  const refusals: BudgetRefusal[] = [];
  const budgeted = createBudgetedProvider(
    recorded.provider,
    {
      maxRequests: cases.length,
      maxInputBytesPerRequest: PROBE_MAX_INPUT_BYTES,
      maxOutputTokens: PROBE_MAX_OUTPUT_TOKENS,
      modelId: arm.model,
    },
    (refusal) => refusals.push(refusal),
  );
  return { arm, provider: budgeted, sent: recorded.sent, refusals, measurements };
}

function createArmProvider(
  arm: ProbeArm,
  input: {
    readonly env: Readonly<Record<string, string | undefined>>;
    readonly apiKey: string;
    readonly baseURL: string;
  },
): { readonly provider: TranslationProvider; readonly measurements: readonly ProbeMeasurement[] } {
  if (!arm.streaming) {
    const created = createTranslationProviderFromEnv(input.env, arm.model);
    if (created.isErr()) {
      fail(`the provider is not configured: ${created.error.message}`);
    }
    return { provider: created.value, measurements: [] };
  }
  try {
    const probe = createStreamingProbeProvider({
      armId: arm.id,
      apiKey: input.apiKey,
      modelId: arm.model,
      baseURL: input.baseURL,
    });
    return { provider: probe.provider, measurements: probe.measurements };
  } catch (thrown) {
    fail(isAppError(thrown) ? formatError(thrown) : "the streaming probe could not be created");
  }
}

async function executeArm(
  prepared: PreparedArm,
  signal: AbortSignal,
): Promise<readonly ScenarioRecord[]> {
  const invoke = (capability: AssistanceCapability, request: unknown, callSignal: AbortSignal) =>
    invokeAssistance(
      prepared.provider,
      prompts.value as AssistancePrompts,
      capability,
      request,
      callSignal,
    );
  const records: ScenarioRecord[] = [];
  for (const entry of cases) {
    records.push(await runScenario(entry, PINNED_LANGUAGES.targetLanguage, invoke, signal));
  }
  return records;
}

interface ArmResult {
  readonly arm: ProbeArm;
  readonly scenarios: readonly ScenarioRecord[];
  readonly measurements: readonly ProbeMeasurement[];
  readonly sent: readonly SentRequest[];
  readonly refusals: readonly BudgetRefusal[];
}

interface ArmSummary {
  readonly armId: string;
  readonly model: string;
  readonly streaming: boolean;
  readonly requests: number;
  readonly totalMs:
    { readonly median: number; readonly p95: number; readonly max: number } | undefined;
  readonly ttftMs:
    { readonly median: number; readonly p95: number; readonly max: number } | undefined;
  readonly productStatus: Readonly<Record<string, number>>;
}

function summarizeArm(result: ArmResult): ArmSummary {
  const totals = result.scenarios.flatMap((record) =>
    record.invocation === undefined ? [] : [Math.round(record.invocation.latencyMs)],
  );
  const ttfts = result.measurements.flatMap((measurement) =>
    measurement.ttftMs === undefined ? [] : [Math.round(measurement.ttftMs)],
  );
  const productStatus: Record<string, number> = {};
  for (const record of result.scenarios) {
    productStatus[record.product.status] = (productStatus[record.product.status] ?? 0) + 1;
  }
  return {
    armId: result.arm.id,
    model: result.arm.model,
    streaming: result.arm.streaming,
    requests: result.sent.length,
    totalMs: totals.length === 0 ? undefined : summarizeLatencies(totals),
    ttftMs: ttfts.length === 0 ? undefined : summarizeLatencies(ttfts),
    productStatus,
  };
}

function combineUsage(results: readonly ArmResult[]): UsageTotals {
  const perArm = results.map((result) =>
    usageTotals(result.sent, (input, output) => estimateCostUsd(result.arm.model, input, output)),
  );
  const costs = perArm.map((entry) => entry.estimatedCostUsdOfKnownUsage);
  const knownCosts = costs.filter((cost): cost is number => cost !== null);
  return {
    sentRequests: perArm.reduce((total, entry) => total + entry.sentRequests, 0),
    unknownUsageRequests: perArm.reduce((total, entry) => total + entry.unknownUsageRequests, 0),
    knownInputTokens: perArm.reduce((total, entry) => total + entry.knownInputTokens, 0),
    knownOutputTokens: perArm.reduce((total, entry) => total + entry.knownOutputTokens, 0),
    estimatedCostUsdOfKnownUsage:
      knownCosts.length === costs.length
        ? knownCosts.reduce((total, cost) => total + cost, 0)
        : null,
  };
}

function summaryDocument(summaries: readonly ArmSummary[], usage: UsageTotals): string {
  const rows = summaries.map(
    (summary) =>
      `| ${summary.armId} | ${summary.model} | ${summary.streaming ? "yes" : "no"} | ${summary.requests} | ` +
      `${summary.ttftMs === undefined ? "n/a" : `${summary.ttftMs.median} / ${summary.ttftMs.p95} / ${summary.ttftMs.max}`} | ` +
      `${summary.totalMs === undefined ? "n/a" : `${summary.totalMs.median} / ${summary.totalMs.p95} / ${summary.totalMs.max}`} | ` +
      `${Object.entries(summary.productStatus)
        .map(([status, count]) => `${status} ${count}`)
        .join(", ")} |`,
  );
  return [
    "# Assistance latency probe",
    "",
    `Median / nearest-rank p95 / maximum in milliseconds, over ${cases.length} cases per arm.`,
    `With ${cases.length} samples the nearest-rank p95 is the maximum.`,
    "",
    "Total latency is the invocation latency around the budget and recorder wrappers;",
    "`measurements[].totalMs` in results.json is measured inside the provider and is smaller by that overhead.",
    "",
    "| Arm | Model | Streaming | Requests | Time to first token | Total latency | Product status at the 3 s deadline |",
    "| --- | ----- | --------- | -------- | ------------------ | ------------- | --------------------------------- |",
    ...rows,
    "",
    `Sent requests: ${usage.sentRequests}; unknown usage: ${usage.unknownUsageRequests}; ` +
      `known input tokens: ${usage.knownInputTokens}; known output tokens: ${usage.knownOutputTokens}; ` +
      `estimated cost of known usage: ${usage.estimatedCostUsdOfKnownUsage?.toFixed(6) ?? "unknown"}.`,
    "",
    "This run establishes no accuracy claim. Answers are latency evidence only; semantic verdicts stay with the frozen rubric and human review.",
    "",
  ].join("\n");
}

const controller = new AbortController();
const cancel = (): void => controller.abort();
process.on("SIGINT", cancel);
process.on("SIGTERM", cancel);

if (values["dry-run"] === true) {
  process.stdout.write("\ndry run: loopback stubs, no credential, no egress, no ledger entry\n");
  const results: ArmResult[] = [];
  for (const arm of PROBE_ARMS) {
    const stub = await startAssistanceStub({
      model: arm.model,
      streaming: arm.streaming,
      delayMs: 320,
      firstChunkDelayMs: 120,
      completionDelayMs: 320,
    });
    try {
      const created = createArmProvider(arm, {
        env: { [TRANSLATE_ENDPOINT_ENV]: stub.endpoint },
        apiKey: "loopback-probe-credential",
        baseURL: stub.endpoint,
      });
      const prepared = prepareArm(arm, created.provider, created.measurements);
      const scenarios = await executeArm(prepared, controller.signal);
      results.push({
        arm,
        scenarios,
        measurements: prepared.measurements,
        sent: prepared.sent,
        refusals: prepared.refusals,
      });
    } finally {
      await stub.close();
    }
  }
  process.stdout.write(`${JSON.stringify(results.map(summarizeArm), null, 2)}\n`);
  process.stdout.write(
    "Stub answers are fixtures: the numbers above depend only on the stub delays and the authored speech timing; " +
      "they say nothing about model accuracy or real latency.\n",
  );
  process.exit(
    results.some((result) => result.refusals.length > 0) || controller.signal.aborted ? 1 : 0,
  );
}

if (values["owner-authorized"] !== true || values.authorization === undefined) {
  fail(
    "an assistance-specific owner authorization, an authorization reference, and the exact authorization " +
      "scope are required. Translation and Muse authorizations are not reused. The runner records the " +
      "operator's assertion; it cannot verify owner consent independently.",
  );
}
if (!/^[\w.:-]{1,128}$/u.test(values.authorization)) {
  fail("the authorization reference must be 1 to 128 letters, digits, '.', ':', '_' or '-'.");
}
if (values["authorization-scope"] !== requiredScope) {
  fail(
    `the authorization scope does not match.\n  expected: ${requiredScope}\n  received: ${values["authorization-scope"] ?? "none"}`,
  );
}
const environment = loadOperationEnvironment(process.env, values["env-file"]);
if (environment.isErr()) {
  fail(`the environment could not be loaded: ${environment.error.message}`);
}
if (environment.value[TRANSLATE_ENDPOINT_ENV] !== undefined) {
  fail("URBUDDY_TRANSLATE_ENDPOINT must be unset for the authorized run.");
}
for (const name of LANGUAGE_ENVIRONMENT_OVERRIDES) {
  if (environment.value[name] !== undefined) {
    fail(`${name} must be unset: the run pins ${JSON.stringify(PINNED_LANGUAGES)}.`);
  }
}
const apiKey = environment.value[TRANSLATE_API_KEY_ENV]?.trim();
if (apiKey === undefined || apiKey === "") {
  fail(`the probe credential is not configured (set ${TRANSLATE_API_KEY_ENV})`);
}
const endpoint = resolveTranslationEndpoint(undefined);
if (endpoint.isErr()) {
  fail(`the probe destination is not resolvable: ${endpoint.error.message}`);
}
const tracingRefusal = tracingEnvironmentRefusal({ ...process.env, ...environment.value });
if (tracingRefusal !== undefined) {
  fail(tracingRefusal);
}

const preparedArms = PROBE_ARMS.map((arm) => {
  const created = createArmProvider(arm, {
    env: environment.value,
    apiKey,
    baseURL: endpoint.value,
  });
  return prepareArm(arm, created.provider, created.measurements);
});

const reservation = reserveAttempt(ASSISTANCE_LEDGER_PATHS, {
  authorization: values.authorization,
  scope: requiredScope,
  costUsd: estimatedCostUsd,
  limits: ASSISTANCE_LEDGER_LIMITS,
});
if (!reservation.reserved) {
  fail(`the assistance ledger refuses this attempt: ${reservation.detail}`);
}
process.stdout.write(`  ledger: reserved before any request; ${reservation.reservation.detail}\n`);

const startedAt = new Date().toISOString();
const results: ArmResult[] = [];

function writeResults(interrupted: boolean): string {
  const usage = combineUsage(results);
  const summaries = results.map(summarizeArm);
  const out = join(RESULTS_DIR, startedAt.replaceAll(":", "-"));
  mkdirSync(out, { recursive: true });
  writeFileSync(
    join(out, "results.json"),
    `${JSON.stringify(
      {
        startedAt,
        mode: "latency-probe",
        scope: requiredScope,
        authorization: values.authorization,
        interrupted,
        usage,
        arms: results.map((result) => ({
          armId: result.arm.id,
          model: result.arm.model,
          streaming: result.arm.streaming,
          measurements: result.measurements,
          scenarios: result.scenarios,
          refusals: result.refusals,
        })),
      },
      null,
      2,
    )}\n`,
  );
  writeFileSync(join(out, "summary.md"), summaryDocument(summaries, usage));
  return out;
}

try {
  for (const prepared of preparedArms) {
    const scenarios = await executeArm(prepared, controller.signal);
    results.push({
      arm: prepared.arm,
      scenarios,
      measurements: prepared.measurements,
      sent: prepared.sent,
      refusals: prepared.refusals,
    });
  }
} catch (error) {
  const partial = writeResults(true);
  reservation.reservation.finish("interrupted", combineUsage(results));
  process.stdout.write(`interrupted: partial results in ${partial}\n`);
  throw error;
}
const usage = combineUsage(results);
reservation.reservation.finish(controller.signal.aborted ? "interrupted" : "completed", usage);

const out = writeResults(controller.signal.aborted);
process.stdout.write(
  `${JSON.stringify(results.map(summarizeArm), null, 2)}\nresults: ${out}\nThe probe establishes no accuracy claim.\n`,
);
process.exitCode =
  results.some((result) => result.refusals.length > 0) || controller.signal.aborted ? 1 : 0;
