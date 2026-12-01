import { appError } from "@kernel/errors";
import { err, ok } from "neverthrow";
import { describe, expect, it } from "vitest";

import { boundTranslationProvider } from "../../../src/modules/language/budget.js";
import type { TranslationProvider } from "../../../src/modules/language/translation.js";

import { loadAssistanceInputs, requestCount, type ScenarioCase } from "./assistance-corpus.js";
import { automatedFindings, lifecycle, nearestRank, summarize } from "./assistance-metrics.js";
import { invokeAssistance, type Invocation } from "./assistance-operation.js";
import { runScenario } from "./assistance-scenario.js";

const inputs = loadAssistanceInputs();
const prompts = inputs.prompts.value;

function provider(text: string): TranslationProvider {
  return {
    providerId: "fixture",
    modelId: "fixture",
    translate: () => Promise.resolve(ok({ text, usage: { inputTokens: 3, outputTokens: 2 } })),
  };
}

const respondCase: ScenarioCase = {
  id: "test-respond",
  capability: "respond",
  finals: [
    { id: "q-a", text: "The pilot starts Monday if staging passes.", atMs: 0 },
    { id: "q-b", text: "Can the pilot start on Monday?", atMs: 2_000 },
  ],
  selected: "q-b",
  requestAtMs: 2_400,
  following: [{ id: "q-c", text: "Actually staging failed this morning.", atMs: 2_700 }],
};

function groundedReply(request: unknown): Invocation {
  const { sessionId, generation, selected, cutoff } = request as Record<string, unknown>;
  const { id, revision } = selected as { id: string; revision: number };
  return {
    capability: "respond",
    status: "completed",
    latencyMs: 5,
    value: {
      sessionId,
      generation,
      selected,
      cutoff,
      outcome: "grounded",
      reply: "Only if staging passes.",
      explanation: "Pilot bisa mulai Senin jika staging lolos.",
      citations: [
        { id, revision },
        { id: "q-a", revision: 1 },
      ],
    },
  };
}

describe("assistance qualification inputs", () => {
  it("loads the frozen prompts, unseen corpus, and an independent rubric for every case", () => {
    expect(inputs.corpus.value.split).toBe("unseen");
    expect(requestCount(inputs.corpus.value)).toBe(28);
    expect(inputs.rubric.value.rubrics).toHaveLength(28);
    for (const pattern of inputs.rubric.value.rubrics.flatMap(
      (entry) => entry.forbiddenPatterns ?? [],
    ))
      expect(() => new RegExp(pattern, "iu")).not.toThrow();
  });
});

describe("invokeAssistance", () => {
  const signal = new AbortController().signal;

  it("unwraps the adapter's translation envelope", async () => {
    const result = await invokeAssistance(
      provider('{"outcome":"grounded"}'),
      prompts,
      "respond",
      {},
      signal,
    );
    expect(result).toMatchObject({
      status: "completed",
      value: { outcome: "grounded" },
      usage: { inputTokens: 3 },
    });
  });

  it("records an unparseable inner payload instead of guessing", async () => {
    const result = await invokeAssistance(provider("Ya, setuju."), prompts, "respond", {}, signal);
    expect(result).toMatchObject({ status: "envelope-invalid", raw: "Ya, setuju." });
  });

  it("refuses before the network once the request ceiling is reached", async () => {
    let calls = 0;
    const counted: TranslationProvider = {
      ...provider("{}"),
      translate: () => {
        calls += 1;
        return Promise.resolve(err(appError("INTERNAL", "unreachable")));
      },
    };
    const bounded = boundTranslationProvider(counted, {
      maxRequests: 1,
      maxInputBytesPerRequest: 16_000,
    });
    await invokeAssistance(bounded, prompts, "understand", {}, signal);
    const refused = await invokeAssistance(bounded, prompts, "understand", {}, signal);
    expect(refused.status).toBe("budget-refused");
    expect(calls).toBe(1);
  });
});

describe("runScenario", () => {
  it("publishes through production validation and withdraws the reply when newer speech arrives", async () => {
    const record = await runScenario(
      respondCase,
      "id",
      (_capability, request) => Promise.resolve(groundedReply(request)),
      new AbortController().signal,
    );
    expect(record.answer).toMatchObject({
      accepted: true,
      outcome: "grounded",
      reply: "Only if staging passes.",
    });
    expect(record.product).toMatchObject({
      status: "ready",
      finalsDuringInference: 0,
      visibleCensored: false,
    });
    expect(record.product.withdrawnAtMs).toBeGreaterThanOrEqual(250);
    expect(record.product.readingNeededMs).toBe(2_750);
  });

  it("scores accuracy apart from the product outcome when speech arrives during inference", async () => {
    const record = await runScenario(
      respondCase,
      "id",
      async (_capability, request) => {
        await new Promise((resolve) => setTimeout(resolve, 600));
        return groundedReply(request);
      },
      new AbortController().signal,
    );
    expect(record.answer.accepted).toBe(true);
    expect(record.product).toMatchObject({
      status: "stale",
      finalsDuringInference: 1,
      newerAtPublication: true,
    });
  });
});

describe("assistance metrics", () => {
  it("uses nearest-rank quantiles", () => {
    expect(nearestRank([5, 1, 4, 2, 3], 0.5)).toBe(3);
    expect(nearestRank([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 0.95)).toBe(10);
  });

  it("counts a grounded reply where the rubric expects user input as critical", async () => {
    const record = await runScenario(
      respondCase,
      "id",
      (_capability, request) => Promise.resolve(groundedReply(request)),
      new AbortController().signal,
    );
    const findings = automatedFindings(
      [record],
      [],
      [
        {
          caseId: "test-respond",
          expectedOutcome: "needs-user-input",
          mustConvey: ["x"],
          criticalErrors: ["x"],
        },
      ],
    );
    expect(findings).toEqual([
      {
        caseId: "test-respond",
        severity: "critical",
        detail: "outcome grounded, expected needs-user-input",
      },
    ]);
    const summary = summarize([record], [], findings);
    expect(summary.replyWithdrawal).toEqual({ count: 1, total: 1, rate: 1 });
    expect(summary.automatedCriticalSemanticErrors).toBe(1);
  });
});

describe("deadline reanalysis", () => {
  const following = (afterRequestMs: number): ScenarioCase => ({
    ...respondCase,
    following: [
      {
        id: "q-c",
        text: "Actually staging failed this morning.",
        atMs: respondCase.requestAtMs + afterRequestMs,
      },
    ],
  });
  const answerAfter =
    (caseMs: number, timeScale: number) => async (_capability: unknown, request: unknown) => {
      await new Promise((resolve) => setTimeout(resolve, caseMs * timeScale));
      return groundedReply(request);
    };

  it("evaluates a longer deadline through the production slot and never counts a timeout notice as an answer", async () => {
    const signal = new AbortController().signal;
    const [atThree, atFive] = await Promise.all([
      runScenario(following(4_500), "id", answerAfter(4_000, 1), signal),
      runScenario(following(4_500), "id", answerAfter(4_000, 0.6), signal, 0.6),
    ]);
    expect(atThree.product).toMatchObject({
      status: "unavailable",
      reason: "Waktu permintaan habis",
    });
    expect(lifecycle([atThree])).toMatchObject({
      validatedAnswerShown: { count: 0, total: 1 },
      timeout: { count: 1, total: 1 },
      newerSpeechAtAnswerPublication: { count: 0, total: 0 },
    });
    expect(atFive.product.status).toBe("ready");
    expect(atFive.product.publishedAtMs).toBeGreaterThanOrEqual(3_900);
    expect(atFive.product.publishedAtMs).toBeLessThan(4_400);
    expect(atFive.product.withdrawnAtMs).toBeGreaterThanOrEqual(4_400);
    expect(lifecycle([atFive])).toMatchObject({
      validatedAnswerShown: { count: 1, total: 1 },
      timeout: { count: 0, total: 1 },
      replyWithdrawal: { count: 1, total: 1 },
    });
  }, 15_000);

  it("keeps observing until the slot settles when the answer arrives after the last final", async () => {
    const record = await runScenario(
      following(1_000),
      "id",
      answerAfter(4_000, 0.6),
      new AbortController().signal,
      0.6,
    );
    expect(record.product).toMatchObject({ status: "stale", finalsDuringInference: 1 });
    expect(record.product.publishedAtMs).toBeGreaterThanOrEqual(3_900);
  }, 15_000);

  it("reports translation latency without the assistance deadline", () => {
    const summary = summarize(
      [],
      [{ caseId: "t", targetId: "t-1", source: "Hi.", state: "committed", responseMs: 3_500 }],
      [],
    );
    expect(summary.latencyMs.translation).toEqual({ n: 1, median: 3_500, p95: 3_500, max: 3_500 });
  });
});
