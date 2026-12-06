import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { setTimeout as delay } from "node:timers/promises";

import { afterEach, describe, expect, it } from "vitest";

import { createPinnedFetch, createStreamingProbeProvider } from "./latency-provider.js";

interface StubOptions {
  readonly pieces: readonly string[];
  readonly promptTokens?: number;
  readonly completionTokens?: number;
  readonly firstChunkDelayMs?: number;
  readonly completionDelayMs?: number;
}

interface Stub {
  readonly baseURL: string;
  readonly requests: () => number;
  readonly close: () => Promise<void>;
}

const servers: Stub[] = [];

afterEach(async () => {
  await Promise.all(servers.splice(0).map((stub) => stub.close()));
});

async function startStreamingStub(options: StubOptions): Promise<Stub> {
  let requests = 0;
  const server = createServer((request: IncomingMessage, response: ServerResponse) => {
    requests += 1;
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      void (async () => {
        response.writeHead(200, { "content-type": "text/event-stream" });
        await delay(options.firstChunkDelayMs ?? 120);
        for (const piece of options.pieces) {
          response.write(
            `data: ${JSON.stringify({
              id: "probe",
              object: "chat.completion.chunk",
              created: 0,
              model: "probe-model",
              choices: [{ index: 0, delta: { content: piece }, finish_reason: null }],
            })}\n\n`,
          );
        }
        await delay(
          Math.max(0, (options.completionDelayMs ?? 320) - (options.firstChunkDelayMs ?? 120)),
        );
        response.write(
          `data: ${JSON.stringify({
            id: "probe",
            object: "chat.completion.chunk",
            created: 0,
            model: "probe-model",
            choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
            usage: {
              prompt_tokens: options.promptTokens ?? 11,
              completion_tokens: options.completionTokens ?? 22,
            },
          })}\n\n`,
        );
        response.write("data: [DONE]\n\n");
        response.end();
      })();
    });
  });
  const listening = new Promise<void>((resolve) => server.once("listening", () => resolve()));
  server.listen(0, "127.0.0.1");
  await listening;
  const stub: Stub = {
    baseURL: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`,
    requests: () => requests,
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
  servers.push(stub);
  return stub;
}

const request = (signal: AbortSignal) => ({
  messages: [
    { role: "system" as const, content: "Urbuddy assistance v1 · understand." },
    { role: "user" as const, content: JSON.stringify({ selected: { id: "u1" } }) },
  ],
  signal,
});

describe("streaming probe provider", () => {
  it("measures time to first token, total latency, and usage", async () => {
    const stub = await startStreamingStub({
      pieces: ['{"transla', 'tion":"jelas"}'],
    });
    const probe = createStreamingProbeProvider({
      armId: "terra-stream",
      apiKey: "probe-credential",
      modelId: "gpt-6.1-terra",
      baseURL: stub.baseURL,
    });

    const result = await probe.provider.translate(request(new AbortController().signal));

    expect(result.isOk()).toBe(true);
    if (result.isOk()) {
      expect(result.value.text).toBe("jelas");
    }
    expect(stub.requests()).toBe(1);
    expect(probe.measurements).toHaveLength(1);
    const measurement = probe.measurements[0];
    expect(measurement?.status).toBe("ok");
    expect(measurement?.ttftMs).toBeGreaterThanOrEqual(100);
    expect(measurement?.totalMs).toBeGreaterThanOrEqual(300);
    expect(measurement?.ttftMs).toBeLessThan(measurement?.totalMs ?? 0);
    expect(measurement?.usage).toEqual({ inputTokens: 11, outputTokens: 22 });
  });

  it("rejects a completion that is not a translation envelope", async () => {
    const stub = await startStreamingStub({ pieces: ["not json"] });
    const probe = createStreamingProbeProvider({
      armId: "luna-stream",
      apiKey: "probe-credential",
      modelId: "gpt-6-luna",
      baseURL: stub.baseURL,
    });

    const result = await probe.provider.translate(request(new AbortController().signal));

    expect(result.isErr()).toBe(true);
    if (result.isErr()) {
      expect(result.error.code).toBe("VALIDATION_FAILED");
    }
    expect(probe.measurements[0]?.status).toBe("failed");
  });

  it("returns CANCELLED for an aborted signal without a request", async () => {
    const stub = await startStreamingStub({ pieces: ['{"translation":"jelas"}'] });
    const probe = createStreamingProbeProvider({
      armId: "terra-stream",
      apiKey: "probe-credential",
      modelId: "gpt-6.1-terra",
      baseURL: stub.baseURL,
    });
    const controller = new AbortController();
    controller.abort();

    const result = await probe.provider.translate(request(controller.signal));

    expect(result.isErr()).toBe(true);
    if (result.isErr()) {
      expect(result.error.code).toBe("CANCELLED");
    }
    expect(stub.requests()).toBe(0);
    expect(probe.measurements[0]?.status).toBe("cancelled");
  });
});

describe("pinned destination", () => {
  const pinned = createPinnedFetch("http://127.0.0.1:9/v1");
  const refusal = (url: string): unknown => {
    try {
      void pinned(url).catch(() => undefined);
      return undefined;
    } catch (thrown) {
      return thrown;
    }
  };

  it("refuses any destination other than the pinned chat completions endpoint", () => {
    expect(refusal("https://api.openai.com/v1/chat/completions")).toMatchObject({
      code: "CONFIG_INVALID",
    });
    expect(refusal("http://127.0.0.1:9/v1/responses")).toMatchObject({ code: "CONFIG_INVALID" });
  });
});
