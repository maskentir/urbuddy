import { setTimeout as delay } from "node:timers/promises";

import { appError } from "@kernel/errors";
import { err, ok } from "neverthrow";
import { z } from "zod";

import type { TranslationProvider } from "../../../src/modules/language/translation.js";

import {
  loadAssistanceInputs,
  type AssistancePrompts,
  type ScenarioCase,
} from "./assistance-corpus.js";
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
  readonly ttftMs?: number;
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

export function createRecordedLatencyProvider(answers: readonly RecordedAnswer[]): {
  readonly provider: TranslationProvider;
  readonly requests: () => number;
} {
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
        await delay(answer.totalMs, undefined, { signal: request.signal });
      } catch {
        return err(appError("CANCELLED", "replay cancelled"));
      }
      return ok({ text: answer.translation });
    },
  };
  return { provider, requests: () => requests };
}

export async function replayAtDeadline(input: {
  readonly entry: ScenarioCase;
  readonly answer: RecordedAnswer;
  readonly deadlineMs: number;
  readonly signal: AbortSignal;
}): Promise<{ readonly record: ScenarioRecord; readonly requests: number }> {
  const { prompts } = loadAssistanceInputs();
  const recorded = createRecordedLatencyProvider([input.answer]);
  const invoke = (capability: AssistanceCapability, request: unknown, callSignal: AbortSignal) =>
    invokeAssistance(
      recorded.provider,
      prompts.value as AssistancePrompts,
      capability,
      request,
      callSignal,
    );
  const record = await runScenario(
    input.entry,
    PINNED_LANGUAGES.targetLanguage,
    invoke,
    input.signal,
    3_000 / input.deadlineMs,
  );
  return { record, requests: recorded.requests() };
}
