import { appError } from "@kernel/errors";
import { err } from "neverthrow";
import { z } from "zod";

import type {
  TranslationProvider,
  TranslationRequest,
  TranslationUsage,
} from "../../../src/modules/language/translation.js";

import type { AssistancePrompts } from "./assistance-corpus.js";

export type AssistanceCapability = keyof AssistancePrompts["system"];

export type InvocationStatus =
  "completed" | "provider-failure" | "envelope-invalid" | "budget-refused" | "cancelled";

export interface Invocation {
  readonly capability: AssistanceCapability;
  readonly status: InvocationStatus;
  readonly latencyMs: number;
  readonly value?: unknown;
  readonly raw?: string;
  readonly detail?: string;
  readonly usage?: TranslationUsage;
}

/**
 * [correctness] The production translation adapter accepts only a
 * `{"translation": string}` completion. Assistance results therefore travel
 * as a JSON string inside that field, so the qualification reuses the
 * adapter's destination pin, zero retries, timeout, and usage reporting
 * unchanged. An unparseable inner string is recorded as `envelope-invalid`.
 */
export async function invokeAssistance(
  provider: TranslationProvider,
  prompts: AssistancePrompts,
  capability: AssistanceCapability,
  request: unknown,
  signal: AbortSignal,
  now: () => number = () => performance.now(),
): Promise<Invocation> {
  const started = now();
  const result = await provider.translate({
    messages: [
      { role: "system", content: `${prompts.system[capability]}\n\n${prompts.envelope}` },
      { role: "user", content: JSON.stringify(request) },
    ],
    signal,
  });
  const latencyMs = now() - started;
  if (result.isErr()) {
    const { code, message, usage } = result.error;
    const status: InvocationStatus =
      code === "CANCELLED"
        ? "cancelled"
        : code === "CONFIG_INVALID" && /ceiling/.test(message)
          ? "budget-refused"
          : "provider-failure";
    return {
      capability,
      status,
      latencyMs,
      detail: `${code}: ${message}${JSON.stringify(result.error.details ?? {})}`,
      ...(usage === undefined ? {} : { usage }),
    };
  }
  const { text, usage } = result.value;
  const usageField = usage === undefined ? {} : { usage };
  try {
    return {
      capability,
      status: "completed",
      latencyMs,
      raw: text,
      value: JSON.parse(text) as unknown,
      ...usageField,
    };
  } catch {
    return { capability, status: "envelope-invalid", latencyMs, raw: text, ...usageField };
  }
}

export const PINNED_LANGUAGES = { sourceLanguage: "auto", targetLanguage: "id" } as const;
export const LANGUAGE_ENVIRONMENT_OVERRIDES = [
  "URBUDDY_TRANSLATION_SOURCE_LANGUAGE",
  "URBUDDY_TRANSLATION_TARGET_LANGUAGE",
] as const;

export type RequestPurpose = "translation" | AssistanceCapability;

export interface SentRequest {
  readonly sequence: number;
  readonly purpose: RequestPurpose;
  readonly outcome: string;
  readonly usage: TranslationUsage | "unknown";
  readonly source?: string;
  readonly context?: readonly string[];
}

const ASSISTANCE_PREFIX = /^Urbuddy assistance v1 · (catch-up|understand|respond)\./u;

function payloadOf(request: TranslationRequest): Record<string, unknown> {
  const content = request.messages.find((message) => message.role === "user")?.content ?? "{}";
  try {
    const parsed: unknown = JSON.parse(content);
    return typeof parsed === "object" && parsed !== null ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function purposeOf(request: TranslationRequest): RequestPurpose {
  const system = request.messages.find((message) => message.role === "system")?.content ?? "";
  return (ASSISTANCE_PREFIX.exec(system)?.[1] as AssistanceCapability | undefined) ?? "translation";
}

function knownUsage(usage: TranslationUsage | undefined): TranslationUsage | "unknown" {
  return usage !== undefined &&
    Number.isSafeInteger(usage.inputTokens) &&
    usage.inputTokens >= 0 &&
    Number.isSafeInteger(usage.outputTokens) &&
    usage.outputTokens >= 0
    ? usage
    : "unknown";
}

/**
 * [security] Wraps the provider adapter beneath the request budget, so it
 * observes exactly the requests that leave the process. A request whose
 * payload names a language other than the pinned pair is refused before it
 * is sent. Every sent request is recorded with its provider-reported usage,
 * or `unknown` when the provider reported none, including failed and
 * invalid responses.
 */
export function recordSentRequests(provider: TranslationProvider): {
  readonly provider: TranslationProvider;
  readonly sent: readonly SentRequest[];
} {
  const sent: SentRequest[] = [];
  return {
    sent,
    provider: {
      providerId: provider.providerId,
      modelId: provider.modelId,
      translate: async (request) => {
        const payload = payloadOf(request);
        const { sourceLanguage, targetLanguage } = payload;
        if (
          (sourceLanguage !== undefined && sourceLanguage !== PINNED_LANGUAGES.sourceLanguage) ||
          (targetLanguage !== undefined && targetLanguage !== PINNED_LANGUAGES.targetLanguage)
        )
          return err(appError("CONFIG_INVALID", "request languages differ from the pinned pair"));
        const purpose = purposeOf(request);
        const sequence = sent.length;
        const result = await provider.translate(request);
        sent.push({
          sequence,
          purpose,
          outcome: result.isOk() ? "ok" : result.error.code,
          usage: knownUsage(result.isOk() ? result.value.usage : result.error.usage),
          ...(purpose === "translation"
            ? {
                source: String(payload["source"] ?? ""),
                context: Array.isArray(payload["context"]) ? payload["context"].map(String) : [],
              }
            : {}),
        });
        return result;
      },
    },
  };
}

export const usageTotalsSchema = z.strictObject({
  sentRequests: z.number().int().nonnegative(),
  unknownUsageRequests: z.number().int().nonnegative(),
  knownInputTokens: z.number().int().nonnegative(),
  knownOutputTokens: z.number().int().nonnegative(),
  estimatedCostUsdOfKnownUsage: z.number().nonnegative().nullable(),
});
export type UsageTotals = z.infer<typeof usageTotalsSchema>;

export function usageTotals(
  sent: readonly SentRequest[],
  estimate: (inputTokens: number, outputTokens: number) => number | undefined,
): UsageTotals {
  const known = sent.flatMap((entry) => (entry.usage === "unknown" ? [] : [entry.usage]));
  const knownInputTokens = known.reduce((total, usage) => total + usage.inputTokens, 0);
  const knownOutputTokens = known.reduce((total, usage) => total + usage.outputTokens, 0);
  return {
    sentRequests: sent.length,
    unknownUsageRequests: sent.length - known.length,
    knownInputTokens,
    knownOutputTokens,
    estimatedCostUsdOfKnownUsage: estimate(knownInputTokens, knownOutputTokens) ?? null,
  };
}
