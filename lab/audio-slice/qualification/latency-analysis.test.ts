import { ok } from "neverthrow";
import { describe, expect, it } from "vitest";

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

const answer = (totalMs: number, translation: string): RecordedAnswer => ({
  caseId: entry.id,
  armId: "fixture",
  totalMs,
  translation,
});

describe("recorded latency replay", () => {
  it("shows an answer that arrives inside the deadline and reports case time", async () => {
    const baseline = await runScenario(
      entry,
      PINNED_LANGUAGES.targetLanguage,
      (capability: AssistanceCapability, request: unknown, signal: AbortSignal) =>
        invokeAssistance(
          fixtureProvider,
          prompts.value as AssistancePrompts,
          capability,
          request,
          signal,
        ),
      new AbortController().signal,
    );
    expect(baseline.answer.accepted).toBe(true);
    const translation = baseline.invocation?.raw;
    expect(translation).toBeTypeOf("string");

    const replay = await replayAtDeadline({
      entry,
      answer: answer(500, translation ?? ""),
      deadlineMs: 6_000,
      signal: new AbortController().signal,
    });

    expect(replay.requests).toBe(1);
    expect(replay.record.product.status).toBe("ready");
    expect(replay.record.product.publishedAtMs).toBeGreaterThanOrEqual(400);
    expect(replay.record.product.publishedAtMs).toBeLessThanOrEqual(2_500);
    expect(replay.record.invocation?.status).toBe("completed");
  }, 90_000);

  it("times out an answer that arrives after the deadline", async () => {
    const baseline = await runScenario(
      entry,
      PINNED_LANGUAGES.targetLanguage,
      (capability: AssistanceCapability, request: unknown, signal: AbortSignal) =>
        invokeAssistance(
          fixtureProvider,
          prompts.value as AssistancePrompts,
          capability,
          request,
          signal,
        ),
      new AbortController().signal,
    );

    const replay = await replayAtDeadline({
      entry,
      answer: answer(5_000, baseline.invocation?.raw ?? ""),
      deadlineMs: 3_000,
      signal: new AbortController().signal,
    });

    expect(replay.requests).toBe(1);
    expect(replay.record.product.status).toBe("unavailable");
    expect(replay.record.product.reason).toMatch(/timed out/u);
    expect(replay.record.invocation?.status).toBe("completed");
    expect(replay.record.invocation?.latencyMs).toBeGreaterThanOrEqual(5_000);
  }, 90_000);
});
