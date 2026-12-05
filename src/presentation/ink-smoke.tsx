import { setTimeout as delay } from "node:timers/promises";

import { appError, toAppError, type AppError } from "@kernel/errors";
import { Box, Text, render } from "ink";
import { err, ok, type Result } from "neverthrow";
import type { JSX } from "react";

export function startupMessageText(version: string, sessionId: string): string {
  return `urbuddy ${version} ready (session ${sessionId})`;
}

export function StartupMessage(properties: {
  readonly version: string;
  readonly sessionId: string;
}): JSX.Element {
  return (
    <Box>
      <Text color="green">{startupMessageText(properties.version, properties.sessionId)}</Text>
    </Box>
  );
}

export function awaitFrameCommit(
  committed: Promise<void>,
  signal: AbortSignal | undefined,
  timeoutMs: number,
): Promise<Result<void, AppError>> {
  if (signal?.aborted === true) {
    return Promise.resolve(err(appError("CANCELLED", "ink smoke cancelled")));
  }
  return new Promise<Result<void, AppError>>((resolve) => {
    let settled = false;
    const onAbort = (): void => {
      settle(err(appError("CANCELLED", "ink smoke cancelled")));
    };
    const timer = setTimeout(() => {
      settle(err(appError("INTERNAL", "ink smoke frame did not commit within its bound")));
    }, timeoutMs);
    const settle = (result: Result<void, AppError>): void => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      resolve(result);
    };
    signal?.addEventListener("abort", onAbort, { once: true });
    void committed.then(
      () => {
        settle(ok(undefined));
      },
      (thrown: unknown) => {
        settle(err(toAppError(thrown, "ink smoke frame commit failed")));
      },
    );
  });
}

const FRAME_COMMIT_TIMEOUT_MS = 5_000;

export interface InkSmokeOptions {
  readonly version: string;
  readonly sessionId: string;
  readonly dwellMs?: number;
  readonly signal?: AbortSignal;
  readonly onFrameCommitted?: () => void | Promise<void>;
}

export async function runInkSmoke(options: InkSmokeOptions): Promise<Result<void, AppError>> {
  if (options.signal !== undefined && options.signal.aborted) {
    return err(appError("CANCELLED", "ink smoke cancelled"));
  }
  try {
    let commitFrame: (() => void) | undefined;
    const frameCommitted = new Promise<void>((resolve) => {
      commitFrame = resolve;
    });
    const app = render(<StartupMessage version={options.version} sessionId={options.sessionId} />, {
      patchConsole: false,
      onRender: () => {
        commitFrame?.();
      },
    });
    try {
      const committed = await awaitFrameCommit(
        frameCommitted,
        options.signal,
        FRAME_COMMIT_TIMEOUT_MS,
      );
      if (committed.isErr()) {
        return committed;
      }
      if (options.onFrameCommitted !== undefined) {
        try {
          await options.onFrameCommitted();
        } catch (thrown: unknown) {
          if (options.signal?.aborted === true) {
            return err(appError("CANCELLED", "ink smoke cancelled"));
          }
          return err(toAppError(thrown, "ink smoke frame announcement failed"));
        }
      }
      await delay(options.dwellMs ?? 50, undefined, { signal: options.signal });
      return ok(undefined);
    } catch (thrown: unknown) {
      if (options.signal !== undefined && options.signal.aborted) {
        return err(appError("CANCELLED", "ink smoke cancelled"));
      }
      return err(toAppError(thrown, "ink smoke dwell failed"));
    } finally {
      app.unmount();
    }
  } catch (thrown: unknown) {
    return err(toAppError(thrown, "ink smoke render failed"));
  }
}
