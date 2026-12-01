import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { appError } from "@kernel/errors";
import { err, ok } from "neverthrow";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  buildTranslationRequest,
  type TranslationProvider,
  type TranslationRequest,
  type TranslationUsage,
} from "../../../src/modules/language/translation.js";

import { loadAssistanceInputs } from "./assistance-corpus.js";
import { reserveAttempt, type LedgerPaths } from "./assistance-ledger.js";
import {
  invokeAssistance,
  PINNED_LANGUAGES,
  recordSentRequests,
  usageTotals,
} from "./assistance-operation.js";

const limits = { maxAttempts: 2, maxCostUsd: 0.6 };
const request = (authorization: string, costUsd = 0.27) => ({
  authorization,
  scope: "model=fixture",
  costUsd,
  limits,
  pid: 4242,
  now: () => new Date("2026-12-01T00:00:00.000Z"),
});

let directory: string;
let paths: LedgerPaths;
beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "assistance-ledger-"));
  paths = {
    ledger: join(directory, "state", "ledger.json"),
    lock: join(directory, "state", "ledger.lock"),
  };
});
afterEach(() => rmSync(directory, { recursive: true, force: true }));

const ledgerOnDisk = () =>
  JSON.parse(readFileSync(paths.ledger, "utf8")) as {
    attempts: { authorization: string; status: string; reservedCostUsd: number; usage?: unknown }[];
  };

describe("assistance attempt reservation", () => {
  it("durably consumes the attempt and its estimate before any request and holds the lock", () => {
    const decision = reserveAttempt(paths, request("owner-1"));
    expect(decision.reserved).toBe(true);
    expect(ledgerOnDisk().attempts).toEqual([
      expect.objectContaining({
        authorization: "owner-1",
        status: "reserved",
        reservedCostUsd: 0.27,
      }),
    ]);
    expect(existsSync(paths.lock)).toBe(true);
  });

  it("refuses a concurrent reservation while the lock is held", () => {
    expect(reserveAttempt(paths, request("owner-1")).reserved).toBe(true);
    const second = reserveAttempt(paths, request("owner-2"));
    expect(second).toMatchObject({
      reserved: false,
      detail: expect.stringContaining("concurrent"),
    });
    expect(ledgerOnDisk().attempts).toHaveLength(1);
  });

  it("refuses a reused authorization reference after the attempt finished", () => {
    const first = reserveAttempt(paths, request("owner-1"));
    if (!first.reserved) throw new Error(first.detail);
    first.reservation.finish("completed", undefined);
    expect(existsSync(paths.lock)).toBe(false);
    expect(reserveAttempt(paths, request("owner-1"))).toMatchObject({
      reserved: false,
      detail: expect.stringContaining("already used"),
    });
    expect(existsSync(paths.lock)).toBe(false);
  });

  it("refuses a malformed ledger without rewriting it or keeping the lock", () => {
    reserveAttempt(paths, request("owner-1"));
    rmSync(paths.lock);
    const malformed = '{"version":"assistance-ledger-v1","attempts":[{"authorization":"x"}]}';
    writeFileSync(paths.ledger, malformed);
    expect(reserveAttempt(paths, request("owner-2"))).toMatchObject({
      reserved: false,
      detail: expect.stringContaining("malformed"),
    });
    writeFileSync(paths.ledger, "not json");
    expect(reserveAttempt(paths, request("owner-3")).reserved).toBe(false);
    expect(readFileSync(paths.ledger, "utf8")).toBe("not json");
    expect(existsSync(paths.lock)).toBe(false);
  });

  it("keeps an interrupted attempt consumed against the attempt and cost ceilings", () => {
    expect(reserveAttempt(paths, request("owner-1")).reserved).toBe(true);
    expect(reserveAttempt(paths, request("owner-2")).reserved).toBe(false);
    rmSync(paths.lock);
    expect(reserveAttempt(paths, request("owner-2", 0.34))).toMatchObject({
      reserved: false,
      detail: expect.stringContaining("cost ceiling"),
    });
    const second = reserveAttempt(paths, request("owner-2"));
    if (!second.reserved) throw new Error(second.detail);
    second.reservation.finish("interrupted", undefined);
    expect(ledgerOnDisk().attempts.map((entry) => entry.status)).toEqual([
      "reserved",
      "interrupted",
    ]);
    expect(reserveAttempt(paths, request("owner-3", 0))).toMatchObject({
      reserved: false,
      detail: expect.stringContaining("attempt ceiling"),
    });
  });
});

function provider(
  reply: (request: TranslationRequest) => ReturnType<TranslationProvider["translate"]>,
) {
  const received: TranslationRequest[] = [];
  return {
    received,
    provider: {
      providerId: "fixture",
      modelId: "fixture",
      translate: (request: TranslationRequest) => {
        received.push(request);
        return reply(request);
      },
    } satisfies TranslationProvider,
  };
}

const signal = new AbortController().signal;
const prompts = loadAssistanceInputs().prompts.value;
const usageOf = (inputTokens: number, outputTokens: number): TranslationUsage => ({
  inputTokens,
  outputTokens,
});

describe("sent-request recording", () => {
  it("records provider usage for every sent request and keeps unknown apart from zero", async () => {
    const replies = [
      ok({ text: "Halo.", usage: usageOf(120, 8) }),
      ok({ text: "{}", usage: usageOf(0, 0) }),
      ok({ text: "not json" }),
      err({ ...appError("INTERNAL", "upstream"), usage: usageOf(300, 0) }),
      err(appError("INTERNAL", "timeout")),
    ];
    const fixture = provider(() => Promise.resolve(replies.shift() ?? ok({ text: "" })));
    const { provider: recorded, sent } = recordSentRequests(fixture.provider);
    await recorded.translate(
      buildTranslationRequest("Hello.", ["Earlier."], PINNED_LANGUAGES, signal),
    );
    for (const capability of ["catch-up", "understand", "respond", "respond"] as const)
      await invokeAssistance(recorded, prompts, capability, { targetLanguage: "id" }, signal);

    expect(sent.map(({ purpose, outcome, usage }) => ({ purpose, outcome, usage }))).toEqual([
      { purpose: "translation", outcome: "ok", usage: usageOf(120, 8) },
      { purpose: "catch-up", outcome: "ok", usage: usageOf(0, 0) },
      { purpose: "understand", outcome: "ok", usage: "unknown" },
      { purpose: "respond", outcome: "INTERNAL", usage: usageOf(300, 0) },
      { purpose: "respond", outcome: "INTERNAL", usage: "unknown" },
    ]);
    expect(usageTotals(sent, (input, output) => input / 1e6 + output / 1e6)).toEqual({
      sentRequests: 5,
      unknownUsageRequests: 2,
      knownInputTokens: 420,
      knownOutputTokens: 8,
      estimatedCostUsdOfKnownUsage: 428 / 1e6,
    });
  });

  it("keeps the exact context each translation request carried", async () => {
    const fixture = provider(() => Promise.resolve(ok({ text: "x" })));
    const { provider: recorded, sent } = recordSentRequests(fixture.provider);
    await recorded.translate(
      buildTranslationRequest(
        "Can it start Monday?",
        ["The pilot is ready.", "Staging passed."],
        PINNED_LANGUAGES,
        signal,
      ),
    );
    expect(sent[0]).toMatchObject({
      source: "Can it start Monday?",
      context: ["The pilot is ready.", "Staging passed."],
    });
  });

  it("refuses a request outside the pinned languages before it is sent", async () => {
    const fixture = provider(() => Promise.resolve(ok({ text: "x" })));
    const { provider: recorded, sent } = recordSentRequests(fixture.provider);
    for (const languages of [
      { sourceLanguage: "en", targetLanguage: "id" },
      { sourceLanguage: "auto", targetLanguage: "ms" },
    ]) {
      const result = await recorded.translate(
        buildTranslationRequest("Hi.", [], languages, signal),
      );
      expect(result.isErr() && result.error.code).toBe("CONFIG_INVALID");
    }
    const assistance = await invokeAssistance(
      recorded,
      prompts,
      "understand",
      { targetLanguage: "en" },
      signal,
    );
    expect(assistance.status).toBe("provider-failure");
    expect(fixture.received).toHaveLength(0);
    expect(sent).toHaveLength(0);
  });
});
