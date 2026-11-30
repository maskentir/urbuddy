import { appError } from "@kernel/errors";
import { err, ok } from "neverthrow";
import { describe, expect, it } from "vitest";

import { boundTranslationProvider } from "../../../src/modules/language/budget.js";
import type { TranslationProvider } from "../../../src/modules/language/translation.js";

import { loadAssistanceInputs, requestCount, type ScenarioCase } from "./assistance-corpus.js";
import { automatedFindings, nearestRank, summarize } from "./assistance-metrics.js";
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
