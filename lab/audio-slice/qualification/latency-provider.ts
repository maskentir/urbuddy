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

const chunkSchema = z.object({
  content: z.unknown(),
  usage_metadata: z
    .object({
      input_tokens: z.number().int().nonnegative(),
      output_tokens: z.number().int().nonnegative(),
    })
    .optional(),
  response_metadata: z.object({ finish_reason: z.string().optional() }).optional(),
});

const failureMetadata = z.object({
  status: z.number().int().min(400).max(599).optional().catch(undefined),
  code: z.string().optional().catch(undefined),
  requestID: z.string().optional().catch(undefined),
});

const TRACING_ENVIRONMENT_VARIABLES = [
  "LANGCHAIN_TRACING",
  "LANGCHAIN_TRACING_V2",
  "LANGSMITH_TRACING",
  "LANGSMITH_TRACING_V2",
] as const;

/** [security] Any tracing variable would send request payloads to a tracing service. */
export function tracingEnvironmentRefusal(
  env: Readonly<Record<string, string | undefined>> = process.env,
): string | undefined {
  const enabled = TRACING_ENVIRONMENT_VARIABLES.filter((name) => env[name] !== undefined);
  return enabled.length === 0
    ? undefined
    : `tracing must be unset for the probe: ${enabled.join(", ")}`;
}

function probeFailure(thrown: unknown, modelId: string): AppError {
  const metadata = failureMetadata.safeParse(thrown);
  const { status, code, requestID } = metadata.success ? metadata.data : {};
  const category =
    status === undefined
      ? thrown instanceof Error && thrown.name === "TimeoutError"
        ? "timeout"
        : thrown instanceof Error && thrown.constructor.name === "APIConnectionError"
          ? "transport"
          : "unknown"
      : status === 429
        ? "rate-limit"
        : status >= 500
          ? "provider-failure"
          : "http-error";
  return appError("INTERNAL", "probe request failed", {
    details: {
      provider: "openai",
      model: modelId,
      category,
      ...(status === undefined ? {} : { httpStatus: String(status) }),
      ...(code === undefined ? {} : { providerCode: code }),
      ...(requestID === undefined ? {} : { requestId: requestID }),
    },
  });
}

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
  const tracingRefusal = tracingEnvironmentRefusal();
  if (tracingRefusal !== undefined) {
    throw appError("CONFIG_INVALID", tracingRefusal);
  }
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
      const refusal = tracingEnvironmentRefusal();
      if (refusal !== undefined) {
        record({ armId: options.armId, totalMs: 0, status: "failed" });
        return err(appError("CONFIG_INVALID", refusal));
      }
      let ttftMs: number | undefined;
      let content = "";
      let usage: TranslationUsage | undefined;
      let finishReason: string | undefined;
      let malformed = false;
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
          const parsed = chunkSchema.safeParse(chunk);
          if (!parsed.success || typeof parsed.data.content !== "string") {
            malformed = true;
            break;
          }
          const text = parsed.data.content;
          if (ttftMs === undefined && text.length > 0) {
            ttftMs = now() - started;
          }
          content += text;
          const metadata = parsed.data.usage_metadata;
          if (metadata !== undefined) {
            usage = { inputTokens: metadata.input_tokens, outputTokens: metadata.output_tokens };
          }
          const reason = parsed.data.response_metadata?.finish_reason;
          if (reason !== undefined) {
            finishReason = reason;
          }
        }
      } catch (thrown) {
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
        return err(probeFailure(thrown, options.modelId));
      }

      const totalMs = now() - started;
      const usageField = usage === undefined ? {} : { usage };
      const failed = (): Result<never, AppError & { readonly usage?: TranslationUsage }> => {
        record({
          armId: options.armId,
          ...(ttftMs === undefined ? {} : { ttftMs }),
          totalMs,
          status: "failed",
          ...usageField,
        });
        return err(appError("VALIDATION_FAILED", "probe completion failed validation"));
      };
      if (malformed || finishReason !== "stop") {
        return failed();
      }
      let parsedContent: unknown;
      try {
        parsedContent = JSON.parse(content);
      } catch {
        return failed();
      }
      const validated = envelopeSchema.safeParse(parsedContent);
      if (!validated.success) {
        return failed();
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
