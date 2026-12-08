import { ok } from "neverthrow";
import { beforeAll, describe, expect, it } from "vitest";

import type { TranslationProvider } from "../../../src/modules/language/translation.js";

import { loadAssistanceInputs, type AssistancePrompts } from "./assistance-corpus.js";
import {
  invokeAssistance,
  PINNED_LANGUAGES,
  type AssistanceCapability,
} from "./assistance-operation.js";
import { runScenario } from "./assistance-scenario.js";
import { stubAnswer } from "./assistance-stub.js";
import { replayAtDeadline, type RecordedAnswer } from "./latency-analysis.js";
import { selectProbeCases } from "./latency-probe.js";

const { prompts, corpus } = loadAssistanceInputs();
const entry = selectProbeCases(corpus.value)[0];
if (entry === undefined) {
  throw new Error("the probe subset is empty");
}

const fixtureProvider: TranslationProvider = {
  providerId: "fixture",
  modelId: "fixture",
  translate: async (request) => {
    const system = request.messages.find((message) => message.role === "system")?.content ?? "";
    const user = JSON.parse(
      request.messages.find((message) => message.role === "user")?.content ?? "{}",
    ) as Record<string, unknown>;
    return ok({ text: JSON.stringify(stubAnswer(system, user)) });
  },
};

const invokeFixture = (capability: AssistanceCapability, request: unknown, signal: AbortSignal) =>
  invokeAssistance(
    fixtureProvider,
    prompts.value as AssistancePrompts,
    capability,
    request,
    signal,
  );

let translation = "";

beforeAll(async () => {
  const baseline = await runScenario(
    entry,
    PINNED_LANGUAGES.targetLanguage,
    invokeFixture,
    new AbortController().signal,
  );
  expect(baseline.answer.accepted).toBe(true);
  translation = baseline.invocation?.raw ?? "";
  expect(translation).not.toBe("");
}, 90_000);

const answer = (totalMs: number): RecordedAnswer => ({
  caseId: entry.id,
  armId: "fixture",
  totalMs,
  translation,
});

describe("recorded latency replay", () => {
  it("shows a 6 s answer at an 8 s deadline and reports case time", async () => {
    const replay = await replayAtDeadline({
      entry,
      answer: answer(6_000),
      deadlineMs: 8_000,
      prompts: prompts.value as AssistancePrompts,
      signal: new AbortController().signal,
    });

    expect(replay.requests).toBe(1);
    expect(replay.deadlineMs).toBe(8_000);
    expect(replay.timeScale).toBeCloseTo(0.375, 6);
    expect(replay.record.product.status).toBe("ready");
    expect(replay.record.product.publishedAtMs).toBeGreaterThanOrEqual(5_500);
    expect(replay.record.product.publishedAtMs).toBeLessThanOrEqual(7_500);
    expect(replay.record.invocation?.status).toBe("completed");
  }, 90_000);

  it("times out the same 6 s answer at a 5 s deadline", async () => {
    const replay = await replayAtDeadline({
      entry,
      answer: answer(6_000),
      deadlineMs: 5_000,
      prompts: prompts.value as AssistancePrompts,
      signal: new AbortController().signal,
    });

    expect(replay.requests).toBe(1);
    expect(replay.timeScale).toBeCloseTo(0.6, 6);
    expect(replay.record.product.status).toBe("unavailable");
    expect(replay.record.product.reason).toMatch(/timed out/u);
    expect(replay.record.invocation?.status).toBe("completed");
  }, 90_000);
});
