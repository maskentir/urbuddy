import { join } from "node:path";
import { fileURLToPath } from "node:url";

const here = fileURLToPath(new URL(".", import.meta.url));

export const ASSISTANCE_LEDGER_PATHS = {
  ledger: join(here, "state", "assistance-attempts.json"),
  lock: join(here, "state", "assistance-attempts.lock"),
} as const;

/** [tooling] Owner decision 2026-12-05: four attempts and a USD 2.00 cumulative reserved estimate. */
export const ASSISTANCE_LEDGER_LIMITS = { maxAttempts: 4, maxCostUsd: 2 } as const;
