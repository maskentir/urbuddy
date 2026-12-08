import { setTimeout as delay } from "node:timers/promises";

import { appError } from "@kernel/errors";
import { err, ok } from "neverthrow";
import { z } from "zod";

import type { TranslationProvider } from "../../../src/modules/language/translation.js";

import type { AssistancePrompts, ScenarioCase } from "./assistance-corpus.js";
import {
  invokeAssistance,
  PINNED_LANGUAGES,
  type AssistanceCapability,
} from "./assistance-operation.js";
import { runScenario, type ScenarioRecord } from "./assistance-scenario.js";

export interface RecordedAnswer {
  readonly caseId: string;
  readonly armId: string;
  readonly totalMs: number;
  readonly translation: string;
}

const sessionSchema = z.object({ sessionId: z.string().min(1).optional() });

function sessionIdOf(
  messages: Parameters<TranslationProvider["translate"]>[0]["messages"],
): string | undefined {
  const content = messages.find((message) => message.role === "user")?.content;
  if (content === undefined) {
    return undefined;
  }
  try {
    return sessionSchema.safeParse(JSON.parse(content)).data?.sessionId;
  } catch {
    return undefined;
  }
}

/**
 * [correctness] `totalMs` is a recorded case-time latency. The replay provider
 * waits `totalMs * timeScale` in wall time, so the fixed 3 s production slot
 * deadline compares against the recorded latency in case time: an answer is
 * shown exactly when `totalMs` is below the replayed deadline.
 */
export function createRecordedLatencyProvider(
  answers: readonly RecordedAnswer[],
  timeScale = 1,
): { readonly provider: TranslationProvider; readonly requests: () => number } {
  const seen = new Set<string>();
  for (const answer of answers) {
    if (seen.has(answer.caseId)) {
      throw new Error(`duplicate recorded answer for case ${answer.caseId}`);
    }
    seen.add(answer.caseId);
  }
  let requests = 0;
  const provider: TranslationProvider = {
    providerId: "recorded",
    modelId: "recorded",
    translate: async (request) => {
      requests += 1;
      if (request.signal.aborted) {
        return err(appError("CANCELLED", "replay cancelled"));
      }
      const sessionId = sessionIdOf(request.messages);
      const answer = answers.find((entry) => entry.caseId === sessionId);
      if (answer === undefined) {
        return err(
          appError(
            "VALIDATION_FAILED",
            `no recorded answer for ${sessionId ?? "an unknown session"}`,
          ),
        );
      }
      try {
        await delay(answer.totalMs * timeScale, undefined, { signal: request.signal });
      } catch {
        return err(appError("CANCELLED", "replay cancelled"));
      }
      return ok({ text: answer.translation });
    },
  };
  return { provider, requests: () => requests };
}

export interface ReplayInput {
  readonly entry: ScenarioCase;
  readonly answer: RecordedAnswer;
  readonly deadlineMs: number;
  readonly prompts: AssistancePrompts;
  readonly signal: AbortSignal;
}

export interface ReplayResult {
  readonly record: ScenarioRecord;
  readonly requests: number;
  readonly deadlineMs: number;
  readonly timeScale: number;
}

export async function replayAtDeadline(input: ReplayInput): Promise<ReplayResult> {
  const timeScale = 3_000 / input.deadlineMs;
  const recorded = createRecordedLatencyProvider([input.answer], timeScale);
  const invoke = (capability: AssistanceCapability, request: unknown, callSignal: AbortSignal) =>
    invokeAssistance(recorded.provider, input.prompts, capability, request, callSignal);
  const record = await runScenario(
    input.entry,
    PINNED_LANGUAGES.targetLanguage,
    invoke,
    input.signal,
    timeScale,
  );
  return { record, requests: recorded.requests(), deadlineMs: input.deadlineMs, timeScale };
}
