import {
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  writeSync,
} from "node:fs";
import { dirname } from "node:path";

import { z } from "zod";

import { usageTotalsSchema } from "./assistance-operation.js";

const attemptSchema = z.strictObject({
  authorization: z.string().min(1),
  scope: z.string().min(1),
  reservedAt: z.string().min(1),
  pid: z.number().int().positive(),
  reservedCostUsd: z.number().nonnegative(),
  status: z.enum(["reserved", "completed", "interrupted"]),
  finishedAt: z.string().min(1).optional(),
  usage: usageTotalsSchema.optional(),
});
type AssistanceAttempt = z.infer<typeof attemptSchema>;

const ledgerSchema = z.strictObject({
  version: z.literal("assistance-ledger-v1"),
  attempts: z.array(attemptSchema),
});
type AssistanceLedger = z.infer<typeof ledgerSchema>;

export interface LedgerPaths {
  readonly ledger: string;
  readonly lock: string;
}

export interface ReservationRequest {
  readonly authorization: string;
  readonly scope: string;
  readonly costUsd: number;
  readonly limits: { readonly maxAttempts: number; readonly maxCostUsd: number };
  readonly pid?: number;
  readonly now?: () => Date;
}

export interface Reservation {
  readonly detail: string;
  finish(status: "completed" | "interrupted", usage: AssistanceAttempt["usage"]): void;
}

export type ReservationDecision =
  | { readonly reserved: true; readonly reservation: Reservation }
  | { readonly reserved: false; readonly detail: string };

function readStrict(path: string): AssistanceLedger {
  if (!existsSync(path)) return { version: "assistance-ledger-v1", attempts: [] };
  return ledgerSchema.parse(JSON.parse(readFileSync(path, "utf8")));
}

/**
 * [correctness] The ledger is replaced through an fsynced temporary file and
 * a rename, so a crash leaves either the previous or the next complete ledger.
 */
function writeDurably(path: string, ledger: AssistanceLedger): void {
  const temporary = `${path}.${process.pid}.tmp`;
  const descriptor = openSync(temporary, "w", 0o600);
  try {
    writeSync(descriptor, `${JSON.stringify(ledger, null, 2)}\n`);
    fsyncSync(descriptor);
  } finally {
    closeSync(descriptor);
  }
  renameSync(temporary, path);
}

function acquireLock(path: string, owner: string): boolean {
  try {
    const descriptor = openSync(path, "wx", 0o600);
    try {
      writeSync(descriptor, owner);
      fsyncSync(descriptor);
    } finally {
      closeSync(descriptor);
    }
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") return false;
    throw error;
  }
}

/**
 * [security] An attempt and its estimated cost are consumed before the first
 * outbound request. The lock is created exclusively and held for the whole
 * run, so a second runner is refused. A run that dies without finishing
 * leaves its lock and a `reserved` entry: the entry stays consumed, and the
 * operator removes the lock only after confirming no run is active.
 */
export function reserveAttempt(
  paths: LedgerPaths,
  request: ReservationRequest,
): ReservationDecision {
  const pid = request.pid ?? process.pid;
  const now = request.now ?? (() => new Date());
  const reservedAt = now().toISOString();
  mkdirSync(dirname(paths.lock), { recursive: true });
  if (
    !acquireLock(
      paths.lock,
      JSON.stringify({ pid, authorization: request.authorization, reservedAt }),
    )
  ) {
    const holder = readFileSync(paths.lock, "utf8");
    return {
      reserved: false,
      detail:
        `another reservation holds ${paths.lock} (${holder}): a concurrent run, or an interrupted run ` +
        "whose attempt remains consumed; remove the lock only after confirming no run is active",
    };
  }
  const refuse = (detail: string): ReservationDecision => {
    rmSync(paths.lock, { force: true });
    return { reserved: false, detail };
  };
  let ledger: AssistanceLedger;
  try {
    ledger = readStrict(paths.ledger);
  } catch (error) {
    return refuse(`the assistance ledger is malformed and was left unchanged: ${String(error)}`);
  }
  const consumedCostUsd = ledger.attempts.reduce(
    (total, entry) => total + entry.reservedCostUsd,
    0,
  );
  const detail =
    `attempts ${ledger.attempts.length}/${request.limits.maxAttempts}, reserved estimate USD ` +
    `${consumedCostUsd.toFixed(6)}/${request.limits.maxCostUsd.toFixed(2)}; ` +
    `this attempt reserves USD ${request.costUsd.toFixed(6)}`;
  if (ledger.attempts.some((entry) => entry.authorization === request.authorization))
    return refuse(`authorization ${request.authorization} was already used; ${detail}`);
  if (ledger.attempts.length + 1 > request.limits.maxAttempts)
    return refuse(`attempt ceiling reached; ${detail}`);
  if (consumedCostUsd + request.costUsd > request.limits.maxCostUsd)
    return refuse(`cumulative estimated cost ceiling reached; ${detail}`);
  writeDurably(paths.ledger, {
    ...ledger,
    attempts: [
      ...ledger.attempts,
      {
        authorization: request.authorization,
        scope: request.scope,
        reservedAt,
        pid,
        reservedCostUsd: request.costUsd,
        status: "reserved",
      },
    ],
  });
  let finished = false;
  return {
    reserved: true,
    reservation: {
      detail,
      finish(status, usage) {
        if (finished) return;
        finished = true;
        const current = readStrict(paths.ledger);
        writeDurably(paths.ledger, {
          ...current,
          attempts: current.attempts.map((entry) =>
            entry.authorization === request.authorization
              ? {
                  ...entry,
                  status,
                  finishedAt: now().toISOString(),
                  ...(usage === undefined ? {} : { usage }),
                }
              : entry,
          ),
        });
        rmSync(paths.lock, { force: true });
      },
    },
  };
}
