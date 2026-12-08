import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { setTimeout as delay } from "node:timers/promises";

type Row = { id: string; revision: number; text: string };

/**
 * [tooling] Schema-valid fixture answers for the loopback stubs. They exercise
 * the production readers and the lifecycle without a provider.
 */
export function stubAnswer(system: string, request: Record<string, unknown>): unknown {
  const evidence = (request["evidence"] ?? []) as Row[];
  const cite = (row: Row | undefined) =>
    row === undefined ? [] : [{ id: row.id, revision: row.revision }];
  const echo = (keys: readonly string[]) =>
    Object.fromEntries(keys.map((key) => [key, request[key]]));
  if (system.includes("· catch-up.")) {
    const last = evidence.at(-1);
    return {
      ...echo(["sessionId", "generation", "targetLanguage", "anchor", "cutoff", "partial"]),
      claims: (["changes", "state", "open"] as const).map((section) => ({
        section,
        text: `[fixture] ${section}`,
        citations: cite(last),
      })),
    };
  }
  const selected = request["selected"] as { id: string };
  const source = evidence.find((row) => row.id === selected.id);
  if (system.includes("· understand.")) {
    return {
      ...echo(["sessionId", "generation", "selected", "cutoff", "targetLanguage"]),
      quote: (source?.text ?? "").split(" ").slice(0, 3).join(" "),
      claims: [{ kind: "stated", text: "[fixture] penjelasan", citations: cite(source) }],
    };
  }
  return {
    ...echo(["sessionId", "generation", "selected", "cutoff"]),
    outcome: request["uncertain"] === true ? "clarification" : "grounded",
    reply: "[fixture] Only after the staging check passes.",
    explanation: "[fixture] penjelasan balasan",
    citations: cite(source),
  };
}

interface StubBody {
  readonly messages: readonly { readonly role: string; readonly content: string }[];
}

function completionContent(body: StubBody): string {
  const system =
    body.messages.find((entry) => entry.role === "system" || entry.role === "developer")?.content ??
    "";
  const user = JSON.parse(
    body.messages.find((entry) => entry.role === "user")?.content ?? "{}",
  ) as Record<string, unknown>;
  const content = system.startsWith("Urbuddy assistance v1")
    ? { translation: JSON.stringify(stubAnswer(system, user)) }
    : { translation: `[fixture] ${String(user["source"] ?? "")}` };
  return JSON.stringify(content);
}

function pieces(content: string): readonly string[] {
  const first = Math.ceil(content.length / 3);
  const second = Math.ceil((content.length * 2) / 3);
  return [content.slice(0, first), content.slice(first, second), content.slice(second)];
}

export interface AssistanceStubOptions {
  readonly model: string;
  readonly streaming: boolean;
  readonly delayMs?: number;
  readonly firstChunkDelayMs?: number;
  readonly completionDelayMs?: number;
}

export interface AssistanceStub {
  readonly endpoint: string;
  readonly close: () => Promise<void>;
}

export async function startAssistanceStub(options: AssistanceStubOptions): Promise<AssistanceStub> {
  const server = createServer((request: IncomingMessage, response: ServerResponse) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      void (async () => {
        const body = JSON.parse(Buffer.concat(chunks).toString()) as StubBody;
        const content = completionContent(body);
        if (!options.streaming) {
          await delay(options.delayMs ?? 0);
          response.writeHead(200, { "content-type": "application/json" });
          response.end(
            JSON.stringify({
              id: "assistance-dry-run",
              object: "chat.completion",
              model: options.model,
              choices: [
                {
                  index: 0,
                  finish_reason: "stop",
                  message: { role: "assistant", content },
                },
              ],
              usage: { prompt_tokens: 0, completion_tokens: 0 },
            }),
          );
          return;
        }
        const first = options.firstChunkDelayMs ?? 120;
        const completion = options.completionDelayMs ?? 320;
        response.writeHead(200, { "content-type": "text/event-stream" });
        await delay(first);
        for (const piece of pieces(content)) {
          response.write(
            `data: ${JSON.stringify({
              id: "assistance-dry-run",
              object: "chat.completion.chunk",
              created: 0,
              model: options.model,
              choices: [{ index: 0, delta: { content: piece }, finish_reason: null }],
            })}\n\n`,
          );
        }
        await delay(Math.max(0, completion - first));
        response.write(
          `data: ${JSON.stringify({
            id: "assistance-dry-run",
            object: "chat.completion.chunk",
            created: 0,
            model: options.model,
            choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
            usage: { prompt_tokens: 0, completion_tokens: 0 },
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
  return {
    endpoint: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`,
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}
