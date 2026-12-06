import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { ASSISTANCE_LEDGER_LIMITS, ASSISTANCE_LEDGER_PATHS } from "./assistance-ledger-policy.js";
import { reserveAttempt, type LedgerPaths } from "./assistance-ledger.js";

let directory: string;
let paths: LedgerPaths;

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "assistance-policy-"));
  paths = { ledger: join(directory, "ledger.json"), lock: join(directory, "ledger.lock") };
});

afterEach(() => rmSync(directory, { recursive: true, force: true }));

function seed(attempts: number, reservedCostUsd: number): void {
  writeFileSync(
    paths.ledger,
    `${JSON.stringify({
      version: "assistance-ledger-v1",
      attempts: Array.from({ length: attempts }, (_, index) => ({
        authorization: `owner-seed-${index}`,
        scope: "seed",
        reservedAt: "2026-12-01T00:00:00.000Z",
        pid: 1,
        reservedCostUsd,
        status: "completed",
      })),
    })}\n`,
  );
}

const attempt = (authorization: string, costUsd: number) => ({
  authorization,
  scope: "mode=latency-probe",
  costUsd,
  limits: ASSISTANCE_LEDGER_LIMITS,
  pid: 4242,
  now: () => new Date("2026-12-05T00:00:00.000Z"),
});

describe("assistance ledger policy", () => {
  it("raises the ceiling to four attempts and USD 2.00", () => {
    expect(ASSISTANCE_LEDGER_LIMITS).toEqual({ maxAttempts: 4, maxCostUsd: 2 });
  });

  it("points every lab runner at one ledger and one lock", () => {
    expect(ASSISTANCE_LEDGER_PATHS.ledger.endsWith(join("state", "assistance-attempts.json"))).toBe(
      true,
    );
    expect(ASSISTANCE_LEDGER_PATHS.lock.endsWith(join("state", "assistance-attempts.lock"))).toBe(
      true,
    );
  });

  it("accepts the probe estimate on top of attempt 1", () => {
    seed(1, 0.269696);
    expect(reserveAttempt(paths, attempt("owner-probe", 0.231168)).reserved).toBe(true);
  });

  it("refuses an estimate that would exceed the cumulative ceiling", () => {
    seed(1, 0.269696);
    expect(reserveAttempt(paths, attempt("owner-probe", 1.8))).toMatchObject({
      reserved: false,
      detail: expect.stringContaining("cumulative estimated cost ceiling"),
    });
  });

  it("accepts a fourth attempt", () => {
    seed(3, 0.1);
    expect(reserveAttempt(paths, attempt("owner-fourth", 0.1)).reserved).toBe(true);
  });

  it("refuses a fifth attempt", () => {
    seed(4, 0.1);
    expect(reserveAttempt(paths, attempt("owner-fifth", 0.1))).toMatchObject({
      reserved: false,
      detail: expect.stringContaining("attempt ceiling reached"),
    });
  });
});
