import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

import { loadAssistanceInputs, type ScenarioCase } from "./assistance-corpus.js";
import {
  automatedFindings,
  lifecycle,
  summarize,
  type TranslationRecord,
} from "./assistance-metrics.js";
import type { Invocation } from "./assistance-operation.js";
import { runScenario, type ScenarioRecord } from "./assistance-scenario.js";

const HELP = `urbuddy assistance reanalysis (offline, no provider)

  pnpm lab:assistance-reanalysis --results <attempt directory> --out <directory>

Recomputes the corrected metrics from a retained results.json, and replays the
recorded model outputs at their recorded latencies through the production
sessions, slot, and freshness rules for assistance deadlines of 3, 5, and 8 s.
The attempt directory is only read.`;

const here = fileURLToPath(new URL(".", import.meta.url));
const PRODUCTION_DEADLINE_MS = 3_000;
const DEADLINES_MS = [3_000, 5_000, 8_000] as const;
const REPETITIONS = 2;

const { values } = parseArgs({
  options: {
    help: { type: "boolean" },
    results: { type: "string" },
    out: { type: "string" },
  },
});
if (values.help === true || values.results === undefined || values.out === undefined) {
  process.stdout.write(`${HELP}\n`);
  process.exit(values.help === true ? 0 : 2);
}

const sha256 = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
const sums = readFileSync(join(values.results, "SHA256SUMS"), "utf8").split("\n");
function verified(name: string): Buffer {
  const bytes = readFileSync(join(values.results ?? "", name));
  const recorded = sums.find((line) => line.endsWith(`  ${name}`))?.split("  ")[0];
  if (recorded !== sha256(bytes))
    throw new Error(`${name} is ${sha256(bytes)}, SHA256SUMS records ${recorded}`);
  return bytes;
}
const resultsBytes = verified("results.json");
const resultsSha256 = sha256(resultsBytes);
const reviewBytes = verified("review.md");

interface Attempt {
  readonly scope: string;
  readonly usage: unknown;
  readonly translations: TranslationRecord[];
  readonly scenarios: ScenarioRecord[];
}
const attempt = JSON.parse(resultsBytes.toString("utf8")) as Attempt;
const { corpus, rubric } = loadAssistanceInputs();
for (const [name, hash] of [
  ["corpus", corpus.sha256],
  ["rubric", rubric.sha256],
] as const)
  if (!attempt.scope.includes(`${name}=${hash}`))
    throw new Error(`the attempt was not run on the current frozen ${name}`);

const corrected = summarize(
  attempt.scenarios,
  attempt.translations,
  automatedFindings(attempt.scenarios, attempt.translations, rubric.value.rubrics),
);

const recorded = new Map(attempt.scenarios.map((record) => [record.caseId, record]));
const cases = corpus.value.cases.filter(
  (entry): entry is ScenarioCase => entry.capability !== "translation",
);
const censored = attempt.scenarios
  .filter((record) => record.invocation?.status !== "completed")
  .map((record) => ({
    caseId: record.caseId,
    status: record.invocation?.status,
    observedMs: Math.round(record.invocation?.latencyMs ?? 0),
    detail: record.invocation?.detail,
  }));

/**
 * [correctness] The replay returns each case's recorded invocation after its
 * recorded latency. A case whose provider call failed is replayed as that
 * failure at the observed time: its true latency is censored, so it is never
 * counted as an answer.
 */
async function replay(deadlineMs: number) {
  const timeScale = PRODUCTION_DEADLINE_MS / deadlineMs;
  const run = new AbortController();
  return await Promise.all(
    cases.map((entry) => {
      const original = recorded.get(entry.id);
      if (original?.invocation === undefined) throw new Error(`${entry.id} has no invocation`);
      const invocation: Invocation = original.invocation;
      return runScenario(
        entry,
        "id",
        async () => {
          await delay(invocation.latencyMs * timeScale);
          return invocation;
        },
        run.signal,
        timeScale,
      );
    }),
  );
}

const consistency: string[] = [];
const counterfactual: Record<string, unknown> = {};
for (const deadlineMs of DEADLINES_MS) {
  const repetitions: ScenarioRecord[][] = [];
  for (let index = 0; index < REPETITIONS; index += 1) repetitions.push(await replay(deadlineMs));
  const [first, ...others] = repetitions;
  if (first === undefined) throw new Error("no repetition ran");
  for (const record of first) {
    const original = recorded.get(record.caseId);
    if (JSON.stringify(record.answer) !== JSON.stringify(original?.answer))
      consistency.push(`${deadlineMs} ms ${record.caseId}: replayed answer differs from recorded`);
    for (const other of others) {
      const twin = other.find((item) => item.caseId === record.caseId);
      if (
        twin?.product.status !== record.product.status ||
        (twin.product.withdrawnAtMs === undefined) !== (record.product.withdrawnAtMs === undefined)
      )
        consistency.push(`${deadlineMs} ms ${record.caseId}: repetitions disagree`);
    }
  }
  const of = (capability: ScenarioRecord["capability"]) =>
    first.filter((record) => record.capability === capability);
  counterfactual[`${deadlineMs / 1_000}s`] = {
    deadlineMs,
    byCapability: {
      "catch-up": lifecycle(of("catch-up")),
      understand: lifecycle(of("understand")),
      respond: lifecycle(of("respond")),
    },
    cases: first.map(({ caseId, capability, product, answer }) => ({
      caseId,
      capability,
      outcome: answer.outcome,
      status: product.status,
      reason: product.reason,
      publishedAtMs: product.publishedAtMs,
      finalsDuringInference: product.finalsDuringInference,
      withdrawnAtMs: product.withdrawnAtMs,
      visibleMs: product.visibleMs,
      visibleCensored: product.visibleCensored,
      readingNeededMs: product.readingNeededMs,
    })),
  };
}

mkdirSync(join(values.out, "review-packet"), { recursive: true });
const source = { results: join(values.results, "results.json"), sha256: resultsSha256 };
writeFileSync(
  join(values.out, "corrected-metrics.json"),
  `${JSON.stringify({ source, usage: attempt.usage, summary: corrected }, null, 2)}\n`,
);
writeFileSync(
  join(values.out, "counterfactual-deadlines.json"),
  `${JSON.stringify({ source, repetitions: REPETITIONS, censored, consistency, deadlines: counterfactual }, null, 2)}\n`,
);
const sheet = reviewBytes.toString("utf8").split("\n");
const items = sheet.flatMap((line) => {
  const match = /^## (\S+) \((\S+)\)$/u.exec(line);
  return match === null ? [] : [{ id: match[1] ?? "", capability: match[2] ?? "" }];
});
writeFileSync(
  join(values.out, "review-packet", "review-sheet.md"),
  [
    ...sheet.slice(0, 4),
    `Source: review.md, sha256 ${sha256(reviewBytes)}, with its automated findings removed. Read README.md first.`,
    ...sheet.slice(4).filter((line) => !line.startsWith("- Automated ")),
  ].join("\n"),
);
writeFileSync(
  join(values.out, "review-packet", "README.md"),
  readFileSync(
    join(here, "..", "..", "..", "evaluation", "assistance", "v1", "review-instructions.md"),
  ),
);
writeFileSync(
  join(values.out, "review-packet", "verdicts.csv"),
  `item,capability,verdict,critical_error,reviewer,notes\n${items.map((item) => `${item.id},${item.capability},,,,`).join("\n")}\n`,
);
process.stdout.write(
  `corrected metrics and counterfactual deadlines written to ${values.out}\n` +
    `consistency issues: ${consistency.length === 0 ? "none" : consistency.join("; ")}\n`,
);
process.exitCode = consistency.length === 0 ? 0 : 1;
