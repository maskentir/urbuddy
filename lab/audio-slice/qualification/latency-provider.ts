import { appError, type AppError } from "@kernel/errors";
import { HumanMessage, SystemMessage } from "@langchain/core/messages";
import { AsyncLocalStorageProviderSingleton } from "@langchain/core/singletons";
import { ChatOpenAI } from "@langchain/openai";
import { err, ok, type Result } from "neverthrow";
import { z } from "zod";

import type {
  TranslationProvider,
  TranslationRequest,
  TranslationResult,
  TranslationUsage,
} from "../../../src/modules/language/translation.js";

export interface ProbeMeasurement {
  readonly armId: string;
  readonly ttftMs?: number;
  readonly totalMs: number;
  readonly usage?: TranslationUsage;
  readonly status: "ok" | "failed" | "cancelled";
}

export interface StreamingProbeOptions {
  readonly armId: string;
  readonly apiKey: string;
  readonly modelId: string;
  readonly baseURL: string;
  readonly timeoutMs?: number;
  readonly maxTokens?: number;
  readonly now?: () => number;
}

const envelopeSchema = z.strictObject({
  translation: z.string().trim().min(1).max(4_000),
});

const chunkUsageSchema = z.object({
  usage_metadata: z
    .object({
      input_tokens: z.number().int().nonnegative(),
      output_tokens: z.number().int().nonnegative(),
    })
    .optional(),
});

export function createPinnedFetch(
  baseURL: string,
): (input: string | URL | Request, init?: RequestInit) => Promise<Response> {
  const destination = `${baseURL.replace(/\/$/, "")}/chat/completions`;
  return (input, init) => {
    const url = String(input);
    if (url !== destination) {
      throw appError("CONFIG_INVALID", "unexpected probe request destination");
    }
    return fetch(url, { ...init, redirect: "error" });
  };
}

export function createStreamingProbeProvider(options: StreamingProbeOptions): {
  readonly provider: TranslationProvider;
  readonly measurements: readonly ProbeMeasurement[];
} {
  const measurements: ProbeMeasurement[] = [];
  const now = options.now ?? (() => performance.now());
  const model = new ChatOpenAI({
    apiKey: options.apiKey,
    model: options.modelId,
    timeout: options.timeoutMs ?? 8_000,
    maxTokens: options.maxTokens ?? 1_024,
    maxRetries: 0,
    useResponsesApi: false,
    streaming: true,
    streamUsage: true,
    verbose: false,
    reasoning: { effort: "none" },
    modelKwargs: { response_format: { type: "json_object" } },
    configuration: {
      baseURL: options.baseURL,
      organization: null,
      project: null,
      logLevel: "off",
      fetch: createPinnedFetch(options.baseURL),
    },
  });

  const record = (measurement: ProbeMeasurement): void => {
    measurements.push(measurement);
  };

  const provider: TranslationProvider = {
    providerId: "openai",
    modelId: options.modelId,
    translate: async (
      request: TranslationRequest,
    ): Promise<Result<TranslationResult, AppError & { readonly usage?: TranslationUsage }>> => {
      const started = now();
      if (request.signal.aborted) {
        record({ armId: options.armId, totalMs: 0, status: "cancelled" });
        return err(appError("CANCELLED", "probe cancelled"));
      }
      let ttftMs: number | undefined;
      let content = "";
      let usage: TranslationUsage | undefined;
      try {
        const stream = await AsyncLocalStorageProviderSingleton.getInstance().run(
          { tracingEnabled: false },
          () =>
            model.stream(
              request.messages.map((entry) =>
                entry.role === "system"
                  ? new SystemMessage(entry.content)
                  : new HumanMessage(entry.content),
              ),
              { signal: request.signal, callbacks: [] },
            ),
        );
        for await (const chunk of stream) {
          const text = typeof chunk.content === "string" ? chunk.content : "";
          if (ttftMs === undefined && text.length > 0) {
            ttftMs = now() - started;
          }
          content += text;
          const parsedUsage = chunkUsageSchema.safeParse(chunk);
          const metadata = parsedUsage.success ? parsedUsage.data.usage_metadata : undefined;
          if (metadata !== undefined) {
            usage = { inputTokens: metadata.input_tokens, outputTokens: metadata.output_tokens };
          }
        }
      } catch {
        const totalMs = now() - started;
        if (request.signal.aborted) {
          record({ armId: options.armId, totalMs, status: "cancelled" });
          return err(appError("CANCELLED", "probe cancelled"));
        }
        record({
          armId: options.armId,
          ...(ttftMs === undefined ? {} : { ttftMs }),
          totalMs,
          status: "failed",
        });
        return err(appError("INTERNAL", "probe request failed"));
      }

      const totalMs = now() - started;
      const usageField = usage === undefined ? {} : { usage };
      let parsed: unknown;
      try {
        parsed = JSON.parse(content);
      } catch {
        record({
          armId: options.armId,
          ...(ttftMs === undefined ? {} : { ttftMs }),
          totalMs,
          status: "failed",
          ...usageField,
        });
        return err(appError("VALIDATION_FAILED", "probe completion failed validation"));
      }
      const validated = envelopeSchema.safeParse(parsed);
      if (!validated.success) {
        record({
          armId: options.armId,
          ...(ttftMs === undefined ? {} : { ttftMs }),
          totalMs,
          status: "failed",
          ...usageField,
        });
        return err(appError("VALIDATION_FAILED", "probe completion failed validation"));
      }
      record({
        armId: options.armId,
        ...(ttftMs === undefined ? {} : { ttftMs }),
        totalMs,
        status: "ok",
        ...usageField,
      });
      return ok({ text: validated.data.translation, ...usageField });
    },
  };

  return { provider, measurements };
}
