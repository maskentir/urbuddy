import { mkdirSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

import { createTranslationProviderFromEnv } from "../../../src/adapters/translation/openai.js";
import { loadOperationEnvironment } from "../../../src/modules/config/environment.js";
import {
  DEFAULT_TRANSLATION_MODEL,
  loadTranslationConfig,
} from "../../../src/modules/config/translation.js";
import type { TranslationProvider } from "../../../src/modules/language/translation.js";
import { ComprehensionEngine } from "../comprehension.js";
import { RuntimeFeed } from "../feed.js";

import {
  loadAssistanceInputs,
  requestCount,
  type AssistanceCase,
  type AssistancePrompts,
  type AssistanceRubric,
  type ScenarioCase,
} from "./assistance-corpus.js";
import { reserveAttempt } from "./assistance-ledger.js";
import {
  automatedFindings,
  summarize,
  type Finding,
  type TranslationRecord,
} from "./assistance-metrics.js";
import {
  invokeAssistance,
  LANGUAGE_ENVIRONMENT_OVERRIDES,
  PINNED_LANGUAGES,
  recordSentRequests,
  usageTotals,
  type SentRequest,
} from "./assistance-operation.js";
import { runScenario, type ScenarioRecord } from "./assistance-scenario.js";
import {
  createBudgetedProvider,
  estimateCostUsd,
  parseBoundedInteger,
  TRANSLATION_RATES_PER_MILLION_TOKENS,
  type BudgetRefusal,
} from "./translation-budget.js";

const HELP = `urbuddy assistance qualification (no audio, no Muse)

  pnpm lab:assistance-qualification --dry-run
  pnpm lab:assistance-qualification --env-file .env --model gpt-6.1-terra \\
    --owner-authorized --authorization <reference> --authorization-scope '<printed scope>'

Runs the frozen unseen corpus through the production translation scheduler and
the production Catch Up, Understand, and Respond sessions, slot, validation,
and retention. --dry-run uses a loopback endpoint at recorded latency points
and never leaves the machine.`;

const here = fileURLToPath(new URL(".", import.meta.url));
const RESULTS_DIR = join(here, "..", "..", "..", "evaluation", "assistance", "results");
const LEDGER_PATHS = {
  ledger: join(here, "state", "assistance-attempts.json"),
  lock: join(here, "state", "assistance-attempts.lock"),
};
const LEDGER_LIMITS = { maxAttempts: 2, maxCostUsd: 0.6 };
const MAX_REQUESTS_CEILING = 32;
const MAX_INPUT_BYTES_CEILING = 16_000;
const MAX_OUTPUT_TOKENS = 1_024;
const FRAMING_ALLOWANCE_BYTES = 2_048;
const ESTIMATED_BYTES_PER_TOKEN = 4;

/**
 * [tooling] Full-response latency points recorded for gpt-6.1-terra on
 * 27 November (evaluation/language/model-selection.md), plus the fixture
 * latency observed in the integrated walkthrough. Those requests carried
 * 267 to 542 input and 15 to 45 output tokens; assistance requests are larger,
 * so these points are a lower bound for assistance latency.
 */
const LATENCY_PROFILES = [
  { id: "fixture-120ms", delayMs: 120 },
  { id: "terra-median-2246ms", delayMs: 2_246 },
  { id: "terra-p95-2640ms", delayMs: 2_640 },
  { id: "terra-holdout-p95-3415ms", delayMs: 3_415 },
] as const;

const { values } = parseArgs({
  options: {
    help: { type: "boolean" },
    "dry-run": { type: "boolean" },
    "env-file": { type: "string" },
    model: { type: "string" },
    "max-requests": { type: "string" },
    "max-input-bytes": { type: "string" },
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
const needed = requestCount(corpus.value);
for (const [name, ceiling] of [
  ["max-requests", MAX_REQUESTS_CEILING],
  ["max-input-bytes", MAX_INPUT_BYTES_CEILING],
] as const) {
  const check = parseBoundedInteger(values[name], ceiling, ceiling, name);
  if (!check.accepted) fail(check.detail);
}
const maxRequests = Number(values["max-requests"] ?? needed);
if (maxRequests < needed)
  fail(`max-requests ${maxRequests} is below the ${needed} the corpus needs.`);
const maxInputBytes = Number(values["max-input-bytes"] ?? MAX_INPUT_BYTES_CEILING);
const model = values.model ?? DEFAULT_TRANSLATION_MODEL;
const rates = TRANSLATION_RATES_PER_MILLION_TOKENS[model];
if (rates === undefined) fail(`no published rate is known for model ${model}.`);
const estimatedInputTokens = Math.ceil(
  (maxRequests * (maxInputBytes + FRAMING_ALLOWANCE_BYTES)) / ESTIMATED_BYTES_PER_TOKEN,
);
const ceilingOutputTokens = maxRequests * MAX_OUTPUT_TOKENS;
const estimatedCostUsd = estimateCostUsd(model, estimatedInputTokens, ceilingOutputTokens) ?? 0;
const counts = Object.groupBy(corpus.value.cases, (entry) => entry.capability);
const requiredScope = [
  `model=${model}`,
  `sourceLanguage=${PINNED_LANGUAGES.sourceLanguage}`,
  `targetLanguage=${PINNED_LANGUAGES.targetLanguage}`,
  `corpus=${corpus.sha256}`,
  `rubric=${rubric.sha256}`,
  `prompts=${prompts.sha256}`,
  `maxRequests=${maxRequests}`,
  `maxInputBytes=${maxInputBytes}`,
  `maxOutputTokens=${MAX_OUTPUT_TOKENS}`,
  `estimatedCostUsd=${estimatedCostUsd.toFixed(6)}`,
].join(";");

process.stdout.write(
  `assistance qualification preflight\n` +
    `  model=${model} provider=openai reasoning=none retries=0 adapter timeout=8000 ms product deadline=3000 ms\n` +
    `  languages: source ${PINNED_LANGUAGES.sourceLanguage}, target ${PINNED_LANGUAGES.targetLanguage} ` +
    `(pinned; ${LANGUAGE_ENVIRONMENT_OVERRIDES.join(" and ")} must be unset)\n` +
    `  corpus sha256=${corpus.sha256} (${corpus.value.cases.length} unseen cases: ` +
    `${Object.entries(counts)
      .map(([capability, entries]) => `${capability} ${entries?.length ?? 0}`)
      .join(", ")})\n` +
    `  rubric sha256=${rubric.sha256} (${rubric.value.rubrics.length} entries)\n` +
    `  prompts sha256=${prompts.sha256} (${prompts.value.version})\n` +
    `  requests: ${needed} needed, ceiling ${maxRequests}; ${maxInputBytes} serialized input bytes ` +
    `per request plus ${FRAMING_ALLOWANCE_BYTES} framing; ${MAX_OUTPUT_TOKENS} output tokens per request\n` +
    `  estimated cost: ${estimatedInputTokens} input tokens (assuming ${ESTIMATED_BYTES_PER_TOKEN} bytes per token) and ` +
    `${ceilingOutputTokens} output tokens (the max-tokens limit) at USD ${rates.input}/${rates.output} per million = ` +
    `USD ${estimatedCostUsd.toFixed(6)}; an estimate, not a guaranteed upper billing bound\n` +
    `  egress: https://api.openai.com/v1/chat/completions only, through the production adapter ` +
    `destination pin; payload is the frozen synthetic corpus text and the frozen prompts; ` +
    `no audio, no Muse, no private data; provider retention is not contractually verified\n` +
    `  required authorization scope: ${requiredScope}\n`,
);

function respondJson(response: ServerResponse, content: unknown): void {
  response.writeHead(200, { "content-type": "application/json" });
  response.end(
    JSON.stringify({
      id: "assistance-dry-run",
      object: "chat.completion",
      model,
      choices: [
        {
          index: 0,
          finish_reason: "stop",
          message: { role: "assistant", content: JSON.stringify(content) },
        },
      ],
      usage: { prompt_tokens: 0, completion_tokens: 0 },
    }),
  );
}

type Row = { id: string; revision: number; text: string };
function stubAnswer(system: string, request: Record<string, unknown>): unknown {
  const evidence = (request["evidence"] ?? []) as Row[];
  const cite = (row: Row | undefined) =>
    row === undefined ? [] : [{ id: row.id, revision: row.revision }];
  const echo = (keys: readonly string[]) =>
    Object.fromEntries(keys.map((key) => [key, request[key]]));
  if (system.includes("· catch-up.")) {
    const last = evidence.at(-1);
    return {
      ...echo(["sessionId", "generation", "targetLanguage", "anchor", "cutoff", "partial"]),
      claims: (["changes", "state", "open"] as const).map((section) => ({
        section,
        text: `[fixture] ${section}`,
        citations: cite(last),
      })),
    };
  }
  const selected = request["selected"] as { id: string };
  const source = evidence.find((row) => row.id === selected.id);
  if (system.includes("· understand.")) {
    return {
      ...echo(["sessionId", "generation", "selected", "cutoff", "targetLanguage"]),
      quote: (source?.text ?? "").split(" ").slice(0, 3).join(" "),
      claims: [{ kind: "stated", text: "[fixture] penjelasan", citations: cite(source) }],
    };
  }
  return {
    ...echo(["sessionId", "generation", "selected", "cutoff"]),
    outcome: request["uncertain"] === true ? "clarification" : "grounded",
    reply: "[fixture] Only after the staging check passes.",
    explanation: "[fixture] penjelasan balasan",
    citations: cite(source),
  };
}

async function startLoopback(delayMs: number) {
  const server = createServer((request: IncomingMessage, response: ServerResponse) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      const body = JSON.parse(Buffer.concat(chunks).toString()) as {
        messages: { role: string; content: string }[];
      };
      const system =
        body.messages.find((entry) => entry.role === "system" || entry.role === "developer")
          ?.content ?? "";
      const user = JSON.parse(
        body.messages.find((entry) => entry.role === "user")?.content ?? "{}",
      ) as Record<string, unknown>;
      const content = system.startsWith("Urbuddy assistance v1")
        ? { translation: JSON.stringify(stubAnswer(system, user)) }
        : { translation: `[fixture] ${String(user["source"] ?? "")}` };
      setTimeout(() => respondJson(response, content), delayMs).unref();
    });
  });
  server.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  return {
    endpoint: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

async function translateCase(
  provider: TranslationProvider,
  entry: Extract<AssistanceCase, { capability: "translation" }>,
  languages: { sourceLanguage: string; targetLanguage: string },
  signal: AbortSignal,
): Promise<TranslationRecord[]> {
  const holder: { engine?: ComprehensionEngine } = {};
  const feed = new RuntimeFeed({
    sessionId: entry.id,
    streamId: "main",
    provider: [],
    authoredTranscripts: [],
    translations: [],
    intelligence: [],
    gapSkips: [],
    onOutput: (output) => holder.engine?.accept(output),
  });
  feed.start();
  const engine = new ComprehensionEngine({
    provider,
    languages,
    signal,
    domain: feed.domain,
    enableProvisionals: false,
  });
  holder.engine = engine;
  const started = performance.now();
  try {
    for (const row of entry.finals) {
      const wait = row.atMs - (entry.finals[0]?.atMs ?? 0) - (performance.now() - started);
      if (wait > 0) await delay(wait, undefined, { signal });
      const event = { type: "final", utteranceId: row.id, revision: 1, text: row.text } as const;
      engine.ingest(event);
      feed.ingestCanonicalEvent(event, 0);
      await feed.idle();
    }
  } finally {
    await engine.finish();
    feed.finish();
    await feed.completion();
  }
  return entry.finals.map((row) => {
    const projected = feed.domain.utterances.find((utterance) => utterance.text === row.text);
    const observed = engine.observations.find(
      (observation) => observation.utteranceId === row.id && observation.type === "committed",
    );
    return {
      caseId: entry.id,
      targetId: row.id,
      source: row.text,
      state: projected?.translation?.state ?? "none",
      ...(projected?.translation?.text === undefined
        ? {}
        : { translation: projected.translation.text }),
      ...(observed?.responseMs === undefined
        ? {}
        : { responseMs: Math.round(observed.responseMs) }),
    };
  });
}

interface Prepared {
  readonly provider: TranslationProvider;
  readonly sent: readonly SentRequest[];
  readonly refusals: BudgetRefusal[];
}

interface Execution {
  readonly translations: TranslationRecord[];
  readonly scenarios: ScenarioRecord[];
  readonly refusals: BudgetRefusal[];
  readonly sent: readonly SentRequest[];
}

function prepare(env: Readonly<Record<string, string | undefined>>): Prepared {
  const config = loadTranslationConfig(true, { ...PINNED_LANGUAGES, translationModel: model }, {});
  if (config.isErr() || !config.value.enabled) fail("the translation configuration is not valid.");
  const created = createTranslationProviderFromEnv(env, model);
  if (created.isErr()) fail(`the provider is not configured: ${created.error.message}`);
  const recorded = recordSentRequests(created.value);
  const refusals: BudgetRefusal[] = [];
  const provider = createBudgetedProvider(
    recorded.provider,
    {
      maxRequests,
      maxInputBytesPerRequest: maxInputBytes,
      maxOutputTokens: MAX_OUTPUT_TOKENS,
      modelId: model,
    },
    (refusal) => refusals.push(refusal),
  );
  return { provider, sent: recorded.sent, refusals };
}

async function execute(
  { provider, sent, refusals }: Prepared,
  concurrent: boolean,
  signal: AbortSignal,
): Promise<Execution> {
  const { targetLanguage } = PINNED_LANGUAGES;
  const translations: TranslationRecord[] = [];
  for (const entry of corpus.value.cases) {
    if (entry.capability !== "translation") continue;
    const before = sent.length;
    const rows = await translateCase(provider, entry, PINNED_LANGUAGES, signal);
    const requests = sent.slice(before);
    translations.push(
      ...rows.map((row) => {
        const request = requests.find((item) => item.source === row.source);
        return request?.context === undefined ? row : { ...row, context: request.context };
      }),
    );
  }
  const invoke = (
    capability: Parameters<typeof invokeAssistance>[2],
    request: unknown,
    callSignal: AbortSignal,
  ) =>
    invokeAssistance(provider, prompts.value as AssistancePrompts, capability, request, callSignal);
  const cases = corpus.value.cases.filter(
    (entry): entry is ScenarioCase => entry.capability !== "translation",
  );
  const scenarios: ScenarioRecord[] = [];
  if (concurrent) {
    scenarios.push(
      ...(await Promise.all(
        cases.map((entry) => runScenario(entry, targetLanguage, invoke, signal)),
      )),
    );
  } else {
    for (const entry of cases)
      scenarios.push(await runScenario(entry, targetLanguage, invoke, signal));
  }
  return { translations, scenarios, refusals, sent };
}

function report(execution: Execution, rubrics: readonly AssistanceRubric[]) {
  const findings: Finding[] = automatedFindings(
    execution.scenarios,
    execution.translations,
    rubrics,
  );
  return { findings, summary: summarize(execution.scenarios, execution.translations, findings) };
}

function reviewSheet(execution: Execution, findings: readonly Finding[]): string {
  const lines = [
    "# Assistance qualification review sheet",
    "",
    "Model identity, tokens, and timings are withheld. Score each item against its rubric before opening results.json.",
    "Verdict: PASS, FAIL (critical), FAIL (non-critical), or NEEDS HUMAN REVIEW.",
    "",
  ];
  for (const row of execution.translations) {
    const entry = rubric.value.rubrics.find(
      (item) => item.caseId === row.caseId && item.targetId === row.targetId,
    );
    lines.push(
      `## ${row.targetId} (translation)`,
      "",
      `- Source: ${row.source}`,
      row.context === undefined
        ? "- Context sent: none (no request was sent)"
        : `- Context sent with the request (${row.context.length}):${row.context.map((item) => `\n  - ${item}`).join("")}`,
      `- Output: ${row.translation ?? `none (${row.state})`}`,
    );
    lines.push(...(entry?.mustConvey ?? []).map((item) => `- Must convey: ${item}`));
    lines.push(...(entry?.criticalErrors ?? []).map((item) => `- Critical if: ${item}`));
    lines.push(
      ...findings
        .filter((item) => item.targetId === row.targetId)
        .map((item) => `- Automated ${item.severity}: ${item.detail}`),
    );
    lines.push("- Verdict:", "");
  }
  for (const record of execution.scenarios) {
    const entry = rubric.value.rubrics.find((item) => item.caseId === record.caseId);
    const source = corpus.value.cases.find((item) => item.id === record.caseId);
    lines.push(`## ${record.caseId} (${record.capability})`, "");
    if (source !== undefined && source.capability !== "translation") {
      const anchor =
        source.capability === "catch-up" ? `mark ${source.mark}` : `selected ${source.selected}`;
      lines.push(`- Request after ${source.finals.at(-1)?.id}, ${anchor}`);
      lines.push(...source.finals.map((row) => `  - ${row.id}: ${row.text}`));
    }
    const { answer } = record;
    lines.push(
      `- Validated answer: ${answer.accepted ? (answer.outcome ?? "accepted") : `rejected (${record.invocation?.status ?? "not invoked"})`}`,
    );
    if (answer.reply !== undefined) lines.push(`- Reply: ${answer.reply}`);
    if (answer.explanation !== undefined) lines.push(`- Explanation: ${answer.explanation}`);
    if (answer.quote !== undefined) lines.push(`- Quote: ${answer.quote}`);
    lines.push(
      ...(answer.claims ?? []).map(
        (claim) => `- ${claim.label}: ${claim.text} [${claim.citations.join(", ")}]`,
      ),
    );
    if (!answer.accepted && record.invocation?.raw !== undefined)
      lines.push(`- Raw (rejected): ${record.invocation.raw}`);
    lines.push(`- Expected outcome: ${entry?.expectedOutcome ?? "n/a"}`);
    lines.push(...(entry?.mustConvey ?? []).map((item) => `- Must convey: ${item}`));
    lines.push(...(entry?.criticalErrors ?? []).map((item) => `- Critical if: ${item}`));
    lines.push(
      ...findings
        .filter((item) => item.caseId === record.caseId && item.targetId === undefined)
        .map((item) => `- Automated ${item.severity}: ${item.detail}`),
    );
    lines.push("- Verdict:", "");
  }
  return `${lines.join("\n")}\n`;
}

const controller = new AbortController();
const cancel = (): void => controller.abort();
process.on("SIGINT", cancel);
process.on("SIGTERM", cancel);

if (values["dry-run"] === true) {
  process.stdout.write("\ndry run: loopback endpoint, no credential, no egress\n");
  const profiles: Record<string, unknown> = {};
  for (const profile of LATENCY_PROFILES) {
    const loopback = await startLoopback(profile.delayMs);
    try {
      const execution = await execute(
        prepare({ URBUDDY_TRANSLATE_ENDPOINT: loopback.endpoint }),
        true,
        controller.signal,
      );
      const { findings, summary } = report(execution, rubric.value.rubrics);
      profiles[profile.id] = {
        delayMs: profile.delayMs,
        budgetRefusals: execution.refusals.length,
        sentRequests: usageTotals(execution.sent, () => undefined),
        translationsWithSentContext: execution.translations.filter(
          (row) => row.context !== undefined,
        ).length,
        committedTranslations: execution.translations.filter((row) => row.translation !== undefined)
          .length,
        lifecycle: {
          invocationStatus: summary.invocationStatus,
          productTimeouts: summary.productTimeouts,
          staleBeforePublication: summary.staleBeforePublication,
          replyWithdrawal: summary.replyWithdrawal,
          replyVisibleMs: summary.replyVisibleMs,
          newerSpeechAtPublication: summary.newerSpeechAtPublication,
          visibleMs: summary.usefulReadingWindow.visibleMs,
        },
        validationRejected: execution.scenarios
          .filter((record) => record.invocation?.status === "completed" && !record.answer.accepted)
          .map((record) => record.caseId),
        automatedFindingsOnStubAnswers: findings.length,
      };
    } finally {
      await loopback.close();
    }
  }
  process.stdout.write(`${JSON.stringify(profiles, null, 2)}\n`);
  process.stdout.write(
    "Stub answers are fixtures: the lifecycle numbers above depend only on latency and the authored speech timing; " +
      "they say nothing about model accuracy.\n",
  );
  process.exit(0);
}

if (values["owner-authorized"] !== true || values.authorization === undefined) {
  fail(
    "an assistance-specific owner authorization, an authorization reference, and the exact authorization " +
      "scope are required. Translation and Muse authorizations are not reused. The runner records the " +
      "operator's assertion; it cannot verify owner consent independently.",
  );
}
if (!/^[\w.:-]{1,128}$/u.test(values.authorization))
  fail("the authorization reference must be 1 to 128 letters, digits, '.', ':', '_' or '-'.");
if (values["authorization-scope"] !== requiredScope) {
  fail(
    `the authorization scope does not match.\n  expected: ${requiredScope}\n  received: ${values["authorization-scope"] ?? "none"}`,
  );
}
const environment = loadOperationEnvironment(process.env, values["env-file"]);
if (environment.isErr()) fail(`the environment could not be loaded: ${environment.error.message}`);
if (environment.value["URBUDDY_TRANSLATE_ENDPOINT"] !== undefined)
  fail("URBUDDY_TRANSLATE_ENDPOINT must be unset for the authorized run.");
for (const name of LANGUAGE_ENVIRONMENT_OVERRIDES)
  if (environment.value[name] !== undefined)
    fail(`${name} must be unset: the run pins ${JSON.stringify(PINNED_LANGUAGES)}.`);
const prepared = prepare(environment.value);
const reservation = reserveAttempt(LEDGER_PATHS, {
  authorization: values.authorization,
  scope: requiredScope,
  costUsd: estimatedCostUsd,
  limits: LEDGER_LIMITS,
});
if (!reservation.reserved)
  fail(`the assistance ledger refuses this attempt: ${reservation.detail}`);
process.stdout.write(`  ledger: reserved before any request; ${reservation.reservation.detail}\n`);

const startedAt = new Date().toISOString();
const estimate = (input: number, output: number) => estimateCostUsd(model, input, output);
let execution: Execution;
try {
  execution = await execute(prepared, false, controller.signal);
} catch (error) {
  reservation.reservation.finish("interrupted", usageTotals(prepared.sent, estimate));
  throw error;
}
const usage = usageTotals(execution.sent, estimate);
reservation.reservation.finish(controller.signal.aborted ? "interrupted" : "completed", usage);
const { findings, summary } = report(execution, rubric.value.rubrics);
const out = join(RESULTS_DIR, startedAt.replaceAll(":", "-"));
mkdirSync(out, { recursive: true });
writeFileSync(
  join(out, "results.json"),
  `${JSON.stringify({ startedAt, scope: requiredScope, authorization: values.authorization, interrupted: controller.signal.aborted, summary, findings, usage, sentRequests: execution.sent, refusals: execution.refusals, translations: execution.translations, scenarios: execution.scenarios }, null, 2)}\n`,
);
writeFileSync(join(out, "review.md"), reviewSheet(execution, findings));
process.stdout.write(
  `${JSON.stringify(summary, null, 2)}\nprovider-reported usage across all ${usage.sentRequests} sent requests: ` +
    `${usage.knownInputTokens} input and ${usage.knownOutputTokens} output tokens, ` +
    `${usage.unknownUsageRequests} with unknown usage; estimated USD ${usage.estimatedCostUsdOfKnownUsage?.toFixed(6) ?? "unknown"} ` +
    `for the known usage\nresults: ${out}\nThe semantic verdicts in review.md are pending; this run establishes no accuracy claim until they are scored.\n`,
);
process.exitCode = execution.refusals.length > 0 || controller.signal.aborted ? 1 : 0;
