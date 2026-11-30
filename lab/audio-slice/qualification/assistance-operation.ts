import type {
  TranslationProvider,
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
